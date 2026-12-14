package main

import (
	"log"
	"net/http"
	"net/url"
	"strings"
)

func (a *app) authorizeMedia(w http.ResponseWriter, r *http.Request) {
	user := currentAccount(r)
	target, err := url.ParseRequestURI(r.Header.Get("X-SiteGuard-Media-URI"))
	if err != nil || target.RawPath != "" {
		http.Error(w, "camera access denied", http.StatusForbidden)
		return
	}
	relative, prefix := strings.CutPrefix(target.Path, "/live/")
	stream, file, separated := strings.Cut(relative, "/")
	if !prefix || !separated || !identifier.MatchString(stream) ||
		file == "" || file == "." || file == ".." || strings.ContainsAny(file, "/\\") {
		http.Error(w, "camera access denied", http.StatusForbidden)
		return
	}
	var allowed bool
	err = a.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM cameras
 WHERE media_path=$1 AND camera_visible(created_by,$2,$3))`, stream, user.Username, user.Role).Scan(&allowed)
	if err != nil {
		accessError(w, "authorize_media", err)
		return
	}
	if !allowed {
		log.Printf("platform access actor=%q operation=authorize_media target=%q outcome=denied", user.Username, stream)
		http.Error(w, "camera access denied", http.StatusForbidden)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
