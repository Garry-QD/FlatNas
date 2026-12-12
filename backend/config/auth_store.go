package config

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// AuthCredential stores authentication secrets and revocation state for a user,
// decoupled from business layout files (data.json / users/*.json).
type AuthCredential struct {
	PasswordHash      string `json:"passwordHash"`
	TokenVersion      int64  `json:"tokenVersion"`
	PasswordUpdatedAt int64  `json:"passwordUpdatedAt,omitempty"`
}

// AuthStoreData persists all user credentials in auth.json.
type AuthStoreData struct {
	Users map[string]AuthCredential `json:"users"`
}

var authStoreMu sync.RWMutex

func resolveAuthFilePath() string {
	if DataDir != "" {
		return filepath.Join(DataDir, "auth.json")
	}
	return AuthFile
}

func resolveUsersDirPath() string {
	if UsersDir != "" {
		return UsersDir
	}
	if DataDir != "" {
		return filepath.Join(DataDir, "users")
	}
	return ""
}

func resolveSystemConfigFilePath() string {
	if SystemConfigFile != "" {
		return SystemConfigFile
	}
	if DataDir != "" {
		return filepath.Join(DataDir, "system.json")
	}
	return ""
}

func readAuthStoreUnlocked(authPath string) (AuthStoreData, bool, error) {
	store := AuthStoreData{Users: make(map[string]AuthCredential)}
	data, err := os.ReadFile(authPath)
	if err != nil {
		if os.IsNotExist(err) {
			return store, false, nil
		}
		return store, false, err
	}
	if err := json.Unmarshal(data, &store); err != nil {
		return AuthStoreData{Users: make(map[string]AuthCredential)}, true, err
	}
	if store.Users == nil {
		store.Users = make(map[string]AuthCredential)
	}
	return store, true, nil
}

func writeAtomicJSONFileUnlocked(path string, v interface{}, perm os.FileMode) error {
	if dir := filepath.Dir(path); dir != "" {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return err
		}
	}
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmpPath := path + ".tmp"
	if err := os.WriteFile(tmpPath, data, perm); err != nil {
		return err
	}
	return os.Rename(tmpPath, path)
}

func normalizeLegacyPasswordToHash(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		hashed, err := bcrypt.GenerateFromPassword([]byte("admin"), 10)
		if err != nil {
			return ""
		}
		return string(hashed)
	}
	if strings.HasPrefix(raw, "$") {
		return raw
	}
	hashed, err := bcrypt.GenerateFromPassword([]byte(raw), 10)
	if err != nil {
		return ""
	}
	return string(hashed)
}

func readJSONMapFile(path string) (map[string]interface{}, bool) {
	if path == "" {
		return nil, false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, false
	}
	var doc map[string]interface{}
	if err := json.Unmarshal(raw, &doc); err != nil || doc == nil {
		return nil, false
	}
	return doc, true
}

func stripPasswordFieldFromFile(path string) {
	doc, ok := readJSONMapFile(path)
	if !ok {
		return
	}
	if _, hasPwd := doc["password"]; !hasPwd {
		return
	}
	delete(doc, "password")
	raw, err := json.Marshal(doc)
	if err != nil {
		log.Printf("AuthMigration: marshal %s failed: %v", path, err)
		return
	}
	tmpPath := path + ".tmp"
	if err := os.WriteFile(tmpPath, raw, 0644); err != nil {
		log.Printf("AuthMigration: write temp %s failed: %v", path, err)
		return
	}
	if err := os.Rename(tmpPath, path); err != nil {
		log.Printf("AuthMigration: rename %s failed: %v", path, err)
	}
}

func readAuthModeForMigration() string {
	sysPath := resolveSystemConfigFilePath()
	if doc, ok := readJSONMapFile(sysPath); ok {
		if mode, ok := doc["authMode"].(string); ok && mode == "multi" {
			return "multi"
		}
	}
	return "single"
}

// MigrateLegacyAuthCredentials idempotently extracts credentials from legacy
// data.json / users/*.json into auth.json and removes password fields from
// business configuration files.
func MigrateLegacyAuthCredentials() error {
	authPath := resolveAuthFilePath()
	if authPath == "" {
		return nil
	}

	authStoreMu.Lock()
	defer authStoreMu.Unlock()

	return migrateLegacyAuthCredentialsLocked(authPath)
}

func migrateLegacyAuthCredentialsLocked(authPath string) error {
	store, exists, err := readAuthStoreUnlocked(authPath)
	if err != nil {
		log.Printf("AuthMigration: failed to parse existing %s (%v), rebuilding from legacy data", authPath, err)
	}

	needWrite := !exists
	authMode := readAuthModeForMigration()
	dataPath := ""
	if DataDir != "" {
		dataPath = filepath.Join(DataDir, "data.json")
	}
	usersDir := resolveUsersDirPath()
	adminUserPath := ""
	if usersDir != "" {
		adminUserPath = filepath.Join(usersDir, "admin.json")
	}

	dataDoc, _ := readJSONMapFile(dataPath)
	adminUserDoc, _ := readJSONMapFile(adminUserPath)

	// 1. Migrate or ensure "admin" unified credential
	if _, hasAdmin := store.Users["admin"]; !hasAdmin {
		var rawPwd string
		if authMode == "multi" {
			if adminUserDoc != nil {
				rawPwd, _ = adminUserDoc["password"].(string)
			}
			if rawPwd == "" && dataDoc != nil {
				rawPwd, _ = dataDoc["password"].(string)
			}
		} else {
			if dataDoc != nil {
				rawPwd, _ = dataDoc["password"].(string)
			}
			if rawPwd == "" && adminUserDoc != nil {
				rawPwd, _ = adminUserDoc["password"].(string)
			}
		}
		store.Users["admin"] = AuthCredential{
			PasswordHash: normalizeLegacyPasswordToHash(rawPwd),
			TokenVersion: 0,
		}
		needWrite = true
	}

	// Always strip legacy password fields from data.json & users/admin.json
	if dataPath != "" {
		stripPasswordFieldFromFile(dataPath)
	}
	if adminUserPath != "" {
		stripPasswordFieldFromFile(adminUserPath)
	}

	// 2. Migrate remaining multi-user files under users/*.json
	if usersDir != "" {
		if entries, err := os.ReadDir(usersDir); err == nil {
			for _, entry := range entries {
				if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
					continue
				}
				username := strings.TrimSuffix(entry.Name(), ".json")
				if username == "" || username == "admin" {
					continue
				}
				userPath := filepath.Join(usersDir, entry.Name())
				if _, existsInAuth := store.Users[username]; !existsInAuth {
					if uDoc, ok := readJSONMapFile(userPath); ok {
						rawPwd, _ := uDoc["password"].(string)
						store.Users[username] = AuthCredential{
							PasswordHash: normalizeLegacyPasswordToHash(rawPwd),
							TokenVersion: 0,
						}
						needWrite = true
					}
				}
				stripPasswordFieldFromFile(userPath)
			}
		}
	}

	if needWrite {
		if err := writeAtomicJSONFileUnlocked(authPath, store, 0600); err != nil {
			return err
		}
	}
	return nil
}

func ensureAuthStoreReadyLocked(authPath string) (AuthStoreData, error) {
	store, exists, err := readAuthStoreUnlocked(authPath)
	if err == nil && exists {
		return store, nil
	}
	if err := migrateLegacyAuthCredentialsLocked(authPath); err != nil {
		return AuthStoreData{Users: make(map[string]AuthCredential)}, err
	}
	store, _, err = readAuthStoreUnlocked(authPath)
	return store, err
}

// GetUserCredential returns the unified credential for username, triggering lazy
// migration if auth.json has not been initialized yet.
func GetUserCredential(username string) (AuthCredential, bool) {
	authPath := resolveAuthFilePath()
	if authPath == "" || username == "" {
		return AuthCredential{}, false
	}

	authStoreMu.Lock()
	defer authStoreMu.Unlock()

	store, err := ensureAuthStoreReadyLocked(authPath)
	if err != nil {
		return AuthCredential{}, false
	}
	cred, ok := store.Users[username]
	if ok {
		return cred, true
	}

	// Lazy migrate single newly dropped users/<username>.json if present
	if username != "admin" {
		if usersDir := resolveUsersDirPath(); usersDir != "" {
			userPath := filepath.Join(usersDir, username+".json")
			if uDoc, exists := readJSONMapFile(userPath); exists {
				rawPwd, _ := uDoc["password"].(string)
				cred = AuthCredential{
					PasswordHash: normalizeLegacyPasswordToHash(rawPwd),
					TokenVersion: 0,
				}
				store.Users[username] = cred
				if err := writeAtomicJSONFileUnlocked(authPath, store, 0600); err == nil {
					stripPasswordFieldFromFile(userPath)
					return cred, true
				}
			}
		}
	}

	return AuthCredential{}, false
}

// UpsertUserCredential creates or updates a user's password hash, optionally
// incrementing tokenVersion to invalidate previously issued JWTs.
func UpsertUserCredential(username, passwordHash string, bumpTokenVersion bool) (AuthCredential, error) {
	authPath := resolveAuthFilePath()
	if authPath == "" {
		return AuthCredential{}, os.ErrInvalid
	}

	authStoreMu.Lock()
	defer authStoreMu.Unlock()

	store, err := ensureAuthStoreReadyLocked(authPath)
	if err != nil && len(store.Users) == 0 {
		store = AuthStoreData{Users: make(map[string]AuthCredential)}
	}

	cred, exists := store.Users[username]
	if !exists {
		cred = AuthCredential{TokenVersion: 0}
	} else if bumpTokenVersion {
		cred.TokenVersion++
	}
	cred.PasswordHash = passwordHash
	cred.PasswordUpdatedAt = time.Now().Unix()
	store.Users[username] = cred

	if err := writeAtomicJSONFileUnlocked(authPath, store, 0600); err != nil {
		return AuthCredential{}, err
	}
	return cred, nil
}

// DeleteUserCredential removes a user's credential from auth.json.
func DeleteUserCredential(username string) error {
	authPath := resolveAuthFilePath()
	if authPath == "" || username == "" {
		return nil
	}

	authStoreMu.Lock()
	defer authStoreMu.Unlock()

	store, exists, err := readAuthStoreUnlocked(authPath)
	if err != nil || !exists {
		return nil
	}
	if _, ok := store.Users[username]; !ok {
		return nil
	}
	delete(store.Users, username)
	return writeAtomicJSONFileUnlocked(authPath, store, 0600)
}

// ValidateUserTokenVersion verifies that username exists in the credential store
// and its stored tokenVersion matches jwtTokenVersion.
func ValidateUserTokenVersion(username string, jwtTokenVersion int64) bool {
	if username == "" || jwtTokenVersion < 0 {
		return false
	}
	authPath := resolveAuthFilePath()
	if authPath == "" {
		// Uninitialized DataDir (e.g. isolated middleware unit tests)
		return jwtTokenVersion == 0
	}

	authStoreMu.Lock()
	defer authStoreMu.Unlock()

	store, err := ensureAuthStoreReadyLocked(authPath)
	if err != nil {
		return false
	}
	cred, ok := store.Users[username]
	if !ok {
		return false
	}
	return cred.TokenVersion == jwtTokenVersion
}

// ExtractJWTTokenVersion reads the tokenVersion claim from JWT claims.
// Missing claims default to 0 so legacy tokens issued before tokenVersion
// continue working until the user's tokenVersion is incremented.
func ExtractJWTTokenVersion(claims map[string]interface{}) (int64, bool) {
	if claims == nil {
		return 0, false
	}
	raw, exists := claims["tokenVersion"]
	if !exists || raw == nil {
		return 0, true
	}
	switch v := raw.(type) {
	case float64:
		if v < 0 || v != float64(int64(v)) {
			return 0, false
		}
		return int64(v), true
	case int64:
		if v < 0 {
			return 0, false
		}
		return v, true
	case int:
		if v < 0 {
			return 0, false
		}
		return int64(v), true
	default:
		return 0, false
	}
}
