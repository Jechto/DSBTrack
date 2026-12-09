//go:build !linux

package main

import (
	"errors"
	"os"
)

func lockTimetable(string) (*os.File, error) {
	return nil, errors.New("NeTEx refresh requires a Linux host")
}
