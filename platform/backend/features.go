package main

import (
	"log"
	"net/http"
	"slices"
)

var features = []string{"live", "overview", "cameras", "incidents", "reports", "models", "settings"}

func (user account) canUse(feature string) bool {
	return user.Role == "Owner" || user.Role == "Admin" || slices.Contains(user.Features, feature)
}

func featureOnly(feature string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user := currentAccount(r)
		if !user.canUse(feature) {
			log.Printf("platform access actor=%q operation=feature_access feature=%s outcome=denied", user.Username, feature)
			http.Error(w, "feature permission required", http.StatusForbidden)
			return
		}
		next(w, r)
	}
}

func (a *app) updateFeatures(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Features []string `json:"features"`
	}
	if !decode(w, r, &body) {
		return
	}
	seen := make(map[string]bool)
	if body.Features == nil {
		http.Error(w, "features must be an array", 400)
		return
	}
	for _, feature := range body.Features {
		if seen[feature] || !slices.Contains(features, feature) {
			http.Error(w, "invalid or duplicate feature", 400)
			return
		}
		seen[feature] = true
	}
	target := r.PathValue("username")
	user := currentAccount(r)
	result, err := a.db.Exec(r.Context(), `UPDATE platform_accounts SET features=$2 WHERE username=$1 AND role='User'
 AND ($3='Owner' OR created_by=$4)`, target, body.Features, user.Role, user.Username)
	if err != nil {
		accessError(w, "update_features", err)
		return
	}
	if result.RowsAffected() == 0 {
		http.Error(w, "User account not found", 404)
		return
	}
	log.Printf("platform access actor=%q operation=update_features target=%q features=%q outcome=success",
		currentAccount(r).Username, target, body.Features)
	w.WriteHeader(http.StatusNoContent)
}
