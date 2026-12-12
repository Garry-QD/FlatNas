package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func setupIsolatedConfigDirs(t *testing.T) string {
	t.Helper()
	oldDataDir := DataDir
	oldUsersDir := UsersDir
	oldAuthFile := AuthFile
	oldSysFile := SystemConfigFile
	oldSecretKey := SecretKey

	base := t.TempDir()
	DataDir = filepath.Join(base, "data")
	UsersDir = filepath.Join(DataDir, "users")
	AuthFile = filepath.Join(DataDir, "auth.json")
	SystemConfigFile = filepath.Join(DataDir, "system.json")
	SecretKey = []byte("unit-test-secret-key-0123456789abcdef")

	if err := os.MkdirAll(UsersDir, 0755); err != nil {
		t.Fatalf("mkdir users: %v", err)
	}
	t.Cleanup(func() {
		DataDir = oldDataDir
		UsersDir = oldUsersDir
		AuthFile = oldAuthFile
		SystemConfigFile = oldSysFile
		SecretKey = oldSecretKey
	})
	return DataDir
}

func TestMigrateLegacyAuthCredentialsIdempotent(t *testing.T) {
	dataDir := setupIsolatedConfigDirs(t)

	legacyHash, err := bcrypt.GenerateFromPassword([]byte("legacy-secret"), 10)
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "system.json"), []byte(`{"authMode":"single"}`), 0644); err != nil {
		t.Fatalf("write system.json: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dataDir, "data.json"), []byte(`{"username":"admin","password":"`+string(legacyHash)+`","groups":[],"version":5}`), 0644); err != nil {
		t.Fatalf("write data.json: %v", err)
	}
	if err := os.WriteFile(filepath.Join(UsersDir, "alice.json"), []byte(`{"username":"alice","password":"plain-alice","groups":[]}`), 0644); err != nil {
		t.Fatalf("write alice.json: %v", err)
	}

	if err := MigrateLegacyAuthCredentials(); err != nil {
		t.Fatalf("first migration failed: %v", err)
	}

	adminCred, ok := GetUserCredential("admin")
	if !ok {
		t.Fatalf("expected admin credential migrated")
	}
	if adminCred.TokenVersion != 0 {
		t.Fatalf("expected initial tokenVersion=0, got %d", adminCred.TokenVersion)
	}
	if bcrypt.CompareHashAndPassword([]byte(adminCred.PasswordHash), []byte("legacy-secret")) != nil {
		t.Fatalf("migrated admin hash did not match legacy password")
	}

	aliceCred, ok := GetUserCredential("alice")
	if !ok {
		t.Fatalf("expected alice credential migrated")
	}
	if bcrypt.CompareHashAndPassword([]byte(aliceCred.PasswordHash), []byte("plain-alice")) != nil {
		t.Fatalf("migrated alice hash did not match plaintext password")
	}

	// Verify password stripped from business files
	var dataMap map[string]interface{}
	rawData, _ := os.ReadFile(filepath.Join(dataDir, "data.json"))
	_ = json.Unmarshal(rawData, &dataMap)
	if _, exists := dataMap["password"]; exists {
		t.Fatalf("expected password stripped from data.json")
	}
	var aliceMap map[string]interface{}
	rawAlice, _ := os.ReadFile(filepath.Join(UsersDir, "alice.json"))
	_ = json.Unmarshal(rawAlice, &aliceMap)
	if _, exists := aliceMap["password"]; exists {
		t.Fatalf("expected password stripped from alice.json")
	}

	// Bump admin password & run migration again -> must remain idempotent and NOT revert
	newHash, _ := bcrypt.GenerateFromPassword([]byte("new-secret"), 10)
	updated, err := UpsertUserCredential("admin", string(newHash), true)
	if err != nil || updated.TokenVersion != 1 {
		t.Fatalf("expected tokenVersion=1 after upsert, got %+v err=%v", updated, err)
	}

	// Simulate an old backup data.json dropped on disk with legacy password; auth.json must win
	_ = os.WriteFile(filepath.Join(dataDir, "data.json"), []byte(`{"username":"admin","password":"`+string(legacyHash)+`","groups":[]}`), 0644)
	if err := MigrateLegacyAuthCredentials(); err != nil {
		t.Fatalf("second migration failed: %v", err)
	}

	afterCred, ok := GetUserCredential("admin")
	if !ok || afterCred.TokenVersion != 1 {
		t.Fatalf("expected tokenVersion=1 preserved after idempotent migration, got %+v", afterCred)
	}
	if bcrypt.CompareHashAndPassword([]byte(afterCred.PasswordHash), []byte("new-secret")) != nil {
		t.Fatalf("expected auth.json password preserved during re-migration")
	}
}

func TestValidateUserTokenVersionCompatibility(t *testing.T) {
	setupIsolatedConfigDirs(t)
	_, err := UpsertUserCredential("admin", "$2a$10$dummy", false)
	if err != nil {
		t.Fatalf("upsert: %v", err)
	}

	// Missing tokenVersion claim -> 0 -> matches initial TokenVersion=0
	tv, ok := ExtractJWTTokenVersion(map[string]interface{}{"username": "admin"})
	if !ok || tv != 0 || !ValidateUserTokenVersion("admin", tv) {
		t.Fatalf("expected legacy JWT without tokenVersion to validate against version 0")
	}

	// Increment tokenVersion -> old tv=0 must now fail
	if _, err := UpsertUserCredential("admin", "$2a$10$dummy2", true); err != nil {
		t.Fatalf("bump: %v", err)
	}
	if ValidateUserTokenVersion("admin", 0) {
		t.Fatalf("expected old tokenVersion=0 to fail after bump")
	}
	if !ValidateUserTokenVersion("admin", 1) {
		t.Fatalf("expected new tokenVersion=1 to pass")
	}
	if ValidateUserTokenVersion("ghost", 0) {
		t.Fatalf("expected unknown user to fail validation")
	}
}
