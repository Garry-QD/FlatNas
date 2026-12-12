package middleware

import (
	"flatnasgo-backend/config"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
)

func parseToken(c *gin.Context) (*jwt.Token, error) {
	tokenString := c.GetHeader("Authorization")
	if tokenString == "" {
		tokenString = c.Query("token")
	} else {
		tokenString = strings.TrimPrefix(tokenString, "Bearer ")
	}

	if tokenString == "" {
		return nil, nil
	}

	return jwt.Parse(
		tokenString,
		func(token *jwt.Token) (interface{}, error) {
			return []byte(config.GetSecretKeyString()), nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
	)
}

func validateTokenClaims(token *jwt.Token) (string, bool) {
	if token == nil || !token.Valid {
		return "", false
	}
	claims, ok := token.Claims.(jwt.MapClaims)
	if !ok {
		return "", false
	}
	username, ok := claims["username"].(string)
	if !ok || strings.TrimSpace(username) == "" {
		return "", false
	}
	jwtTV, ok := config.ExtractJWTTokenVersion(claims)
	if !ok {
		return "", false
	}
	if !config.ValidateUserTokenVersion(username, jwtTV) {
		return "", false
	}
	return username, true
}

func AuthMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		token, err := parseToken(c)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
			return
		}
		username, ok := validateTokenClaims(token)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
			return
		}
		c.Set("username", username)
		c.Next()
	}
}

func OptionalAuthMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		token, err := parseToken(c)
		if err == nil {
			if username, ok := validateTokenClaims(token); ok {
				c.Set("username", username)
			}
		}
		c.Next()
	}
}
