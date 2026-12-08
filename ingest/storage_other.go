//go:build !linux

package main

import "io"

func writeVolumeMetrics(io.Writer) {}
