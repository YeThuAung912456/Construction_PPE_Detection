package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func requestForRole(role string) *http.Request {
	request := httptest.NewRequest(http.MethodPut, "/api/v1/active-model", nil)
	return request.WithContext(context.WithValue(request.Context(), accountKey{}, account{Username: "tester", Role: role}))
}

func TestAdminOnly(t *testing.T) {
	handler := adminOnly("select_model", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	for role, want := range map[string]int{"Owner": http.StatusNoContent, "Admin": http.StatusNoContent, "User": http.StatusForbidden} {
		response := httptest.NewRecorder()
		handler(response, requestForRole(role))
		if response.Code != want {
			t.Errorf("%s: got %d, want %d", role, response.Code, want)
		}
	}
}

func TestUserFeatureDoesNotGrantOtherOperations(t *testing.T) {
	request := requestForRole("User")
	request = request.WithContext(context.WithValue(request.Context(), accountKey{},
		account{Username: "tester", Role: "User", Features: []string{"cameras"}}))
	for feature, want := range map[string]int{"cameras": 204, "live": 403, "incidents": 403} {
		response := httptest.NewRecorder()
		featureOnly(feature, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })(response, request)
		if response.Code != want {
			t.Errorf("%s: got %d, want %d", feature, response.Code, want)
		}
	}
}

func TestUserCannotSetOrClearCameraModel(t *testing.T) {
	for _, value := range []json.RawMessage{json.RawMessage(`"ppe-yolo11"`), json.RawMessage(`null`)} {
		response := httptest.NewRecorder()
		var model *string
		if readCameraModel(response, requestForRole("User"), value, &model) || response.Code != http.StatusForbidden {
			t.Errorf("User model field %s: expected 403", value)
		}
	}
	var model *string
	if !readCameraModel(httptest.NewRecorder(), requestForRole("User"), nil, &model) {
		t.Error("User should be allowed to omit the model field")
	}
}

func TestAnonymousRequestRejectedBeforeDatabaseLookup(t *testing.T) {
	handler := (&app{}).signedIn(func(http.ResponseWriter, *http.Request) {
		t.Fatal("anonymous request reached protected handler")
	})
	response := httptest.NewRecorder()
	handler(response, httptest.NewRequest(http.MethodGet, "/api/v1/dashboard", nil))
	if response.Code != http.StatusUnauthorized {
		t.Errorf("got %d, want 401", response.Code)
	}
}
