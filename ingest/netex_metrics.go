package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore/policy"
	"github.com/Azure/azure-sdk-for-go/sdk/azidentity"
)

func authorizeTimetable(ctx context.Context, credential *azidentity.ClientSecretCredential, req *http.Request, clientID string) error {
	token, err := credential.GetToken(ctx, policy.TokenRequestOptions{Scopes: []string{clientID + "/.default"}})
	if err != nil {
		return fmt.Errorf("NeTEx download token failed (%T)", err)
	}
	req.Header.Set("Authorization", "Bearer "+token.Token)
	return nil
}

func netexMetrics(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	if stamp, err := os.Stat(filepath.Join(netexDir, "last-check")); err == nil {
		fmt.Fprintf(w, "# TYPE dsb_netex_last_check_timestamp_seconds gauge\ndsb_netex_last_check_timestamp_seconds %d\n", stamp.ModTime().Unix())
	}
	m, err := readTimetable(filepath.Join(netexDir, "latest"))
	if err != nil {
		return
	}
	var size int64
	for _, f := range m.Files {
		size += f.Bytes
	}
	fmt.Fprintf(w, "# TYPE dsb_netex_rail_files gauge\ndsb_netex_rail_files %d\n", len(m.Files))
	fmt.Fprintf(w, "# TYPE dsb_netex_xml_bytes gauge\ndsb_netex_xml_bytes %d\n", size)
	fmt.Fprintf(w, "# TYPE dsb_netex_snapshot_timestamp_seconds gauge\ndsb_netex_snapshot_timestamp_seconds %d\n", m.ImportedAt.Unix())
}
