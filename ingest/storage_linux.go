package main

import (
	"fmt"
	"io"
	"syscall"
)

func writeVolumeMetrics(w io.Writer) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs("/kafka-volume", &stat); err != nil {
		return
	}
	block := uint64(stat.Bsize)
	fmt.Fprintf(w, "# TYPE dsb_kafka_volume_size_bytes gauge\ndsb_kafka_volume_size_bytes %d\n", stat.Blocks*block)
	fmt.Fprintf(w, "# TYPE dsb_kafka_volume_available_bytes gauge\ndsb_kafka_volume_available_bytes %d\n", stat.Bavail*block)
	fmt.Fprintf(w, "# TYPE dsb_kafka_volume_used_bytes gauge\ndsb_kafka_volume_used_bytes %d\n", (stat.Blocks-stat.Bfree)*block)
}
