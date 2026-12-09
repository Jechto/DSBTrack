package main

import (
	"strings"
	"testing"
)

func TestReadLineIDsAcrossFiles(t *testing.T) {
	lines := map[string]struct{}{}
	for _, doc := range []string{
		`<PublicationDelivery><Line id="regional-1"><PublicCode>RE</PublicCode></Line><Line id="regional-2"><PublicCode>RE</PublicCode></Line></PublicationDelivery>`,
		`<PublicationDelivery xmlns:n="http://www.netex.org.uk/netex"><n:Line id="regional-1"/><LineRef ref="other"/></PublicationDelivery>`,
	} {
		if err := readLineIDs(strings.NewReader(doc), lines); err != nil {
			t.Fatal(err)
		}
	}
	if len(lines) != 2 {
		t.Fatalf("expected 2 unique Line IDs, got %v", lines)
	}
}
