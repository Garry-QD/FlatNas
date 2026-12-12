package handlers

import (
	"flatnasgo-backend/config"
	"flatnasgo-backend/models"
	"flatnasgo-backend/utils"
	"flatnasgo-backend/ws"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"
)

func IssueUserToken(username string, tokenVersion int64) (string, error) {
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"username":     username,
		"tokenVersion": tokenVersion,
		"exp":          time.Now().Add(time.Hour * 24 * 30).Unix(),
	})
	return token.SignedString([]byte(config.GetSecretKeyString()))
}

// ApplyUserPasswordChange hashes newPassword, updates the unified credential store,
// increments tokenVersion to revoke old JWTs, disconnects active WS sessions, and
// issues a fresh JWT for the current session.
func ApplyUserPasswordChange(username, newPassword string) (string, config.AuthCredential, error) {
	hashed, err := utils.HashPassword(newPassword)
	if err != nil {
		return "", config.AuthCredential{}, err
	}
	cred, err := config.UpsertUserCredential(username, hashed, true)
	if err != nil {
		return "", config.AuthCredential{}, err
	}
	if b := ws.GetBroadcaster(); b != nil {
		b.DisconnectUser(username)
	}
	newToken, err := IssueUserToken(username, cred.TokenVersion)
	if err != nil {
		return "", cred, err
	}
	return newToken, cred, nil
}

func Login(c *gin.Context) {
	var req models.LoginRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}

	sysConfig := getCachedSystemConfig()

	if sysConfig.AuthMode == "single" && req.Username == "" {
		req.Username = "admin"
	}
	if sysConfig.AuthMode == "multi" && req.Username == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Username is required"})
		return
	}

	cred, ok := config.GetUserCredential(req.Username)
	match := false

	if !ok {
		// If admin user not found, initialize default admin credential
		if req.Username == "admin" {
			hashed, err := bcrypt.GenerateFromPassword([]byte("admin"), 10)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
				return
			}
			cred, err = config.UpsertUserCredential("admin", string(hashed), false)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create default user"})
				return
			}
			if bcrypt.CompareHashAndPassword([]byte(cred.PasswordHash), []byte(req.Password)) == nil {
				match = true
			}
		} else {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "User not found or password incorrect"})
			return
		}
	} else {
		storedPwd := cred.PasswordHash
		if storedPwd == "" {
			storedPwd = "admin"
		}

		if len(storedPwd) > 0 && storedPwd[0] == '$' {
			if bcrypt.CompareHashAndPassword([]byte(storedPwd), []byte(req.Password)) == nil {
				match = true
			}
		} else if req.Password == storedPwd {
			match = true
			hashed, err := bcrypt.GenerateFromPassword([]byte(req.Password), 10)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
				return
			}
			cred, err = config.UpsertUserCredential(req.Username, string(hashed), false)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save user"})
				return
			}
		}
	}

	if match {
		tokenString, err := IssueUserToken(req.Username, cred.TokenVersion)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to sign token"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"success": true, "token": tokenString, "username": req.Username})
	} else {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Password incorrect"})
	}
}

type ChangePasswordRequest struct {
	Password string `json:"password"`
}

func ChangePassword(c *gin.Context) {
	username := c.GetString("username")
	if username == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}

	var req ChangePasswordRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}
	if len(req.Password) < 4 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Password must be at least 4 characters"})
		return
	}

	newToken, cred, err := ApplyUserPasswordChange(username, req.Password)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update password"})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success":      true,
		"token":        newToken,
		"tokenVersion": cred.TokenVersion,
	})
}

type AddUserRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type LicenseRequest struct {
	Key string `json:"key"`
}

func initUserFile(username string, hashedPassword string) error {
	userFile := filepath.Join(config.UsersDir, username+".json")

	if _, err := os.Stat(userFile); err != nil {
		userData := map[string]interface{}{
			"username":      username,
			"groups":        []interface{}{},
			"widgets":       []interface{}{},
			"appConfig":     map[string]interface{}{},
			"rssFeeds":      []interface{}{},
			"rssCategories": []interface{}{},
			"version":       int64(0),
		}

		var defaultData map[string]interface{}
		if err := utils.ReadJSON(config.DefaultFile, &defaultData); err == nil {
			for _, key := range []string{"groups", "widgets", "appConfig", "rssFeeds", "rssCategories"} {
				if v, ok := defaultData[key]; ok {
					userData[key] = v
				}
			}
		}

		if err := utils.WriteJSON(userFile, userData); err != nil {
			return err
		}
	}

	_, err := config.UpsertUserCredential(username, hashedPassword, false)
	return err
}

func Register(c *gin.Context) {
	sysConfig := getCachedSystemConfig()
	if sysConfig.AuthMode != "multi" {
		c.JSON(http.StatusForbidden, gin.H{"error": "Registration is only available in multi-user mode"})
		return
	}

	var req AddUserRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}

	if req.Username == "" || req.Password == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Username and password required"})
		return
	}

	if len(req.Password) < 4 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Password must be at least 4 characters"})
		return
	}

	if req.Username == "admin" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Cannot register as admin"})
		return
	}

	userFile := filepath.Join(config.UsersDir, req.Username+".json")
	if _, err := os.Stat(userFile); err == nil {
		c.JSON(http.StatusConflict, gin.H{"error": "User already exists"})
		return
	}

	hashed, err := bcrypt.GenerateFromPassword([]byte(req.Password), 10)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
		return
	}

	if err := initUserFile(req.Username, string(hashed)); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create user"})
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}

func GetUsers(c *gin.Context) {
	username := c.GetString("username")
	if username != "admin" {
		c.JSON(http.StatusForbidden, gin.H{"error": "Permission denied"})
		return
	}

	files, err := os.ReadDir(config.UsersDir)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to read users directory"})
		return
	}

	var users []string
	for _, file := range files {
		if !file.IsDir() && strings.HasSuffix(file.Name(), ".json") {
			name := strings.TrimSuffix(file.Name(), ".json")
			users = append(users, name)
		}
	}
	c.JSON(http.StatusOK, gin.H{"users": users})
}

func AddUser(c *gin.Context) {
	var req AddUserRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}

	if req.Username == "" || req.Password == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Username and password required"})
		return
	}

	if req.Username == "admin" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Cannot add admin user manually"})
		return
	}

	userFile := filepath.Join(config.UsersDir, req.Username+".json")
	if _, err := os.Stat(userFile); err == nil {
		c.JSON(http.StatusConflict, gin.H{"error": "User already exists"})
		return
	}

	hashed, err := bcrypt.GenerateFromPassword([]byte(req.Password), 10)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
		return
	}

	if err := initUserFile(req.Username, string(hashed)); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save user"})
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}

func DeleteUser(c *gin.Context) {
	currentUsername := c.GetString("username")
	if currentUsername != "admin" {
		c.JSON(http.StatusForbidden, gin.H{"error": "Permission denied"})
		return
	}

	username := c.Param("usr")
	if username == "" || username == "admin" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid username"})
		return
	}

	userFile := filepath.Join(config.UsersDir, username+".json")
	if err := os.Remove(userFile); err != nil && !os.IsNotExist(err) {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete user"})
		return
	}

	_ = config.DeleteUserCredential(username)
	if b := ws.GetBroadcaster(); b != nil {
		b.DisconnectUser(username)
	}
	cleanUserData(username)

	c.JSON(http.StatusOK, gin.H{"success": true})
}

func cleanUserData(username string) {
	memoPattern := filepath.Join(config.DataDir, "memo_"+sanitizeFileName(username)+"_*.json")
	if matches, err := filepath.Glob(memoPattern); err == nil {
		for _, m := range matches {
			_ = os.Remove(m)
		}
	}

	transferUserDir := filepath.Join(config.DocDir, "transfer", "users", username)
	_ = os.RemoveAll(transferUserDir)

	_ = filepath.WalkDir(config.ConfigVersionsDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if strings.HasPrefix(d.Name(), sanitizeFileName(username)+"_") {
			_ = os.Remove(path)
		}
		return nil
	})
}

func sanitizeFileName(name string) string {
	var b strings.Builder
	for _, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteRune('_')
		}
	}
	s := strings.Trim(b.String(), "_")
	if s == "" {
		return "user"
	}
	return s
}

func UploadLicense(c *gin.Context) {
	var req LicenseRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}

	licenseFile := filepath.Join(config.DataDir, "license.key")
	if err := os.WriteFile(licenseFile, []byte(req.Key), 0644); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save license"})
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}
