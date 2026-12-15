package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

const sessionCookie = "siteguard_session"
const sessionSeconds = 12 * 60 * 60

var operationalFeatures = []string{"live", "overview", "cameras", "incidents", "reports", "models", "settings"}

type account struct {
	Username string `json:"username"`
	Role     string `json:"role"`
	Features []string `json:"features"`
}

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type accountKey struct{}

func bootstrapAdmin(ctx context.Context, db *pgxpool.Pool) error {
	var exists bool
	if err := db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM platform_accounts WHERE role IN ('Owner','Admin'))`).Scan(&exists); err != nil || exists {
		return err
	}
	password := os.Getenv("PLATFORM_ADMIN_PASSWORD")
	if !validPassword(password) {
		return errors.New("set PLATFORM_ADMIN_PASSWORD to 16–72 bytes before starting a new database")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, `INSERT INTO platform_accounts (username,password_hash,role)
 VALUES ('admin',$1,'Owner') ON CONFLICT DO NOTHING`, hash)
	return err
}

func validPassword(password string) bool {
	return len(password) >= 16 && len(password) <= 72
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(data); err != nil {
		log.Printf("platform response encode: %v", err)
	}
}

func accessError(w http.ResponseWriter, operation string, err error) {
	log.Printf("platform access operation=%s error=%v", operation, err)
	http.Error(w, "platform request failed", 500)
}

func (a *app) login(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var body credentials
	if !decode(w, r, &body) {
		return
	}
	var hash []byte
	user := account{Username: body.Username, Features: operationalFeatures}
	ctx := r.Context()
	err := a.db.QueryRow(ctx, `SELECT password_hash, role FROM platform_accounts WHERE username=$1`, body.Username).Scan(&hash, &user.Role)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		accessError(w, "login_lookup", err)
		return
	}
	if err != nil || !validPassword(body.Password) || bcrypt.CompareHashAndPassword(hash, []byte(body.Password)) != nil {
		log.Print("platform access operation=login outcome=denied")
		http.Error(w, "invalid username or password", 401)
		return
	}
	var random [32]byte
	if _, err := rand.Read(random[:]); err != nil {
		accessError(w, "login_token", err)
		return
	}
	token := base64.RawURLEncoding.EncodeToString(random[:])
	digest := sha256.Sum256([]byte(token))
	result, err := a.db.Exec(ctx, `INSERT INTO platform_sessions
 SELECT $1,username,now() + interval '12 hours'
 FROM platform_accounts WHERE username=$2 AND password_hash=$3 FOR SHARE`, digest[:], user.Username, hash)
	if err != nil {
		accessError(w, "login_session", err)
		return
	}
	if result.RowsAffected() != 1 {
		http.Error(w, "sign in again", 401)
		return
	}
	http.SetCookie(w, makeSessionCookie(token, sessionSeconds))
	writeJSON(w, 200, user)
}

func makeSessionCookie(token string, age int) *http.Cookie {
	return &http.Cookie{Name: sessionCookie, Value: token, Path: "/", MaxAge: age, HttpOnly: true,
		SameSite: http.SameSiteStrictMode, Secure: os.Getenv("PLATFORM_SECURE_COOKIE") == "true"}
}

func (a *app) signedIn(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		cookie, err := r.Cookie(sessionCookie)
		if err != nil || len(cookie.Value) != 43 {
			http.Error(w, "sign in required", 401)
			return
		}
		digest := sha256.Sum256([]byte(cookie.Value))
		user := account{Features: operationalFeatures}
		err = a.db.QueryRow(r.Context(), `SELECT a.username,a.role FROM platform_sessions s
 JOIN platform_accounts a ON a.username=s.username WHERE s.token_hash=$1 AND s.expires_at>now()`, digest[:]).Scan(&user.Username, &user.Role)
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "sign in required", 401)
			return
		}
		if err != nil {
			accessError(w, "session_lookup", err)
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), accountKey{}, user)))
	}
}

func currentAccount(r *http.Request) account {
	user, _ := r.Context().Value(accountKey{}).(account)
	return user
}

func requireAdmin(w http.ResponseWriter, r *http.Request, operation string) bool {
	user := currentAccount(r)
	if user.Role == "Admin" || user.Role == "Owner" {
		return true
	}
	log.Printf("platform access actor=%q operation=%s outcome=denied", user.Username, operation)
	http.Error(w, "administrator permission required", 403)
	return false
}

func adminOnly(operation string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if requireAdmin(w, r, operation) {
			next(w, r)
		}
	}
}

func readCameraModel(w http.ResponseWriter, r *http.Request, value json.RawMessage, model **string) bool {
	if value == nil {
		return true
	}
	if !requireAdmin(w, r, "assign_camera_model") {
		return false
	}
	if err := json.Unmarshal(value, model); err != nil {
		http.Error(w, "invalid model ID", 400)
		return false
	}
	return true
}

func (a *app) session(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, currentAccount(r))
}

func (a *app) logout(w http.ResponseWriter, r *http.Request) {
	cookie, _ := r.Cookie(sessionCookie)
	digest := sha256.Sum256([]byte(cookie.Value))
	if _, err := a.db.Exec(r.Context(), `DELETE FROM platform_sessions WHERE token_hash=$1`, digest[:]); err != nil {
		accessError(w, "logout", err)
		return
	}
	http.SetCookie(w, makeSessionCookie("", -1))
	w.WriteHeader(204)
}

func (a *app) changePassword(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if !decode(w, r, &body) {
		return
	}
	if !validPassword(body.NewPassword) || body.NewPassword == body.CurrentPassword || !validPassword(body.CurrentPassword) {
		http.Error(w, "enter your current password and a different new password of 16–72 bytes", 400)
		return
	}
	ctx := r.Context()
	user := currentAccount(r)
	tx, err := a.db.Begin(ctx)
	if err != nil {
		accessError(w, "change_password_begin", err)
		return
	}
	defer tx.Rollback(ctx)
	var existing []byte
	if err := tx.QueryRow(ctx, `SELECT password_hash FROM platform_accounts WHERE username=$1 FOR UPDATE`, user.Username).Scan(&existing); err != nil {
		accessError(w, "change_password_lookup", err)
		return
	}
	if bcrypt.CompareHashAndPassword(existing, []byte(body.CurrentPassword)) != nil {
		log.Printf("platform access actor=%q operation=change_password outcome=denied", user.Username)
		http.Error(w, "current password is incorrect", 403)
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(body.NewPassword), bcrypt.DefaultCost)
	if err != nil {
		accessError(w, "change_password_hash", err)
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE platform_accounts SET password_hash=$1 WHERE username=$2`, hash, user.Username); err != nil {
		accessError(w, "change_password_save", err)
		return
	}
	if _, err := tx.Exec(ctx, `DELETE FROM platform_sessions WHERE username=$1`, user.Username); err != nil {
		accessError(w, "change_password_sessions", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		accessError(w, "change_password_commit", err)
		return
	}
	log.Printf("platform access actor=%q operation=change_password outcome=success", user.Username)
	http.SetCookie(w, makeSessionCookie("", -1))
	w.WriteHeader(204)
}

func (a *app) changeUsername(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username        string `json:"username"`
		CurrentPassword string `json:"currentPassword"`
	}
	if !decode(w, r, &body) {
		return
	}
	user := currentAccount(r)
	if !identifier.MatchString(body.Username) || body.Username == user.Username || !validPassword(body.CurrentPassword) {
		http.Error(w, "enter a different valid username and your current password", http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	tx, err := a.db.Begin(ctx)
	if err != nil {
		accessError(w, "change_username_begin", err)
		return
	}
	defer tx.Rollback(ctx)
	var hash []byte
	if err := tx.QueryRow(ctx, `SELECT password_hash FROM platform_accounts WHERE username=$1 FOR UPDATE`, user.Username).Scan(&hash); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "session expired", http.StatusUnauthorized)
		} else {
			accessError(w, "change_username_lookup", err)
		}
		return
	}
	if bcrypt.CompareHashAndPassword(hash, []byte(body.CurrentPassword)) != nil {
		log.Printf("platform access actor=%q operation=change_username outcome=denied", user.Username)
		http.Error(w, "current password is incorrect", http.StatusForbidden)
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE platform_accounts SET username=$1 WHERE username=$2`, body.Username, user.Username); err != nil {
		var pgError *pgconn.PgError
		if errors.As(err, &pgError) && pgError.Code == "23505" {
			log.Printf("platform access actor=%q operation=change_username target=%q outcome=conflict", user.Username, body.Username)
			http.Error(w, "username already exists", http.StatusConflict)
		} else {
			accessError(w, "change_username_save", err)
		}
		return
	}
	if _, err := tx.Exec(ctx, `DELETE FROM platform_sessions WHERE username=$1`, body.Username); err != nil {
		accessError(w, "change_username_sessions", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		accessError(w, "change_username_commit", err)
		return
	}
	log.Printf("platform access actor=%q operation=change_username target=%q outcome=success", user.Username, body.Username)
	http.SetCookie(w, makeSessionCookie("", -1))
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) listAccounts(w http.ResponseWriter, r *http.Request) {
	user := currentAccount(r)
	queryJSON(w, a.db.QueryRow(r.Context(), `SELECT COALESCE(jsonb_agg(
 jsonb_build_object('username',username,'role',role,'features',$3::text[]) ORDER BY username),'[]') FROM platform_accounts
 WHERE $1='Owner' OR (role='User' AND created_by=$2)`, user.Role, user.Username, operationalFeatures))
}

func (a *app) createAccount(w http.ResponseWriter, r *http.Request) {
	var body struct {
		credentials
		Role string `json:"role"`
	}
	if !decode(w, r, &body) {
		return
	}
	if !identifier.MatchString(body.Username) || !validPassword(body.Password) {
		http.Error(w, "invalid username or password length", 400)
		return
	}
	user := currentAccount(r)
	if body.Role == "" {
		body.Role = "User"
	}
	if body.Role != "User" && (body.Role != "Admin" || user.Role != "Owner") {
		log.Printf("platform access actor=%q operation=create_account outcome=role_denied", user.Username)
		http.Error(w, "account role not permitted", 403)
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(body.Password), bcrypt.DefaultCost)
	if err != nil {
		accessError(w, "hash_account_password", err)
		return
	}
	if _, err := a.db.Exec(r.Context(), `INSERT INTO platform_accounts (username,password_hash,role,created_by)
 VALUES ($1,$2,$3,$4)`, body.Username, hash, body.Role, user.Username); err != nil {
		var pgError *pgconn.PgError
		if errors.As(err, &pgError) && pgError.Code == "23505" {
			http.Error(w, "username already exists", 409)
			return
		}
		accessError(w, "create_account", err)
		return
	}
	log.Printf("platform access actor=%q operation=create_account target=%q outcome=success", currentAccount(r).Username, body.Username)
	writeJSON(w, 201, account{Username: body.Username, Role: body.Role, Features: operationalFeatures})
}
