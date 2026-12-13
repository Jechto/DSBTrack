# Learning Go with the DSB ingester

One process reads one message at a time from the Azure Service Bus subscription. Kafka stores the original SIRI XML in `dsb.raw`. A message can contain several journeys. Keeping the envelope intact lets a later parser replay it.

## Read the code

Start at `forward` in [main.go](main.go). It constructs a Kafka record, waits for a successful write, then completes the Azure message. Think of the function as the body of a Python worker loop.

- `:=` declares a local variable and lets Go infer its type.
- `if err != nil { return err }` propagates a failure to the caller.
- `[]byte` holds the XML bytes. The worker never needs to parse the timetable.
- `*azservicebus.ReceivedMessage` points to the received message, including the lock needed to complete it.
- `producer` and `settler` are small interfaces. Any type with the required method satisfies the interface. The tests use a fake instead of cloud credentials.

Then read `run`. It opens both clients once, calls `forward` in a loop and closes clients with `defer`. The context tells blocking calls when Docker asks the process to stop. A lost message lock after publishing is logged and the worker continues; other failures exit the process and Compose restarts it. Service Bus errors log SDK codes when available, without logging error text or credentials.

From this directory, run `go test -v ./...` and `go vet ./...`. The container build also runs the tests and compiles a standalone Linux binary. No Go installation is needed on the VPS.

## Delivery and replay

| Kafka field | Meaning |
|---|---|
| Key | DSB uses the decimal Azure sequence number. Optional regional sources prefix it with the dataset ID and a colon. |
| Header `siri-dataset` | Regional dataset ID. Absence denotes legacy DSB 785. |
| Value | Original XML bytes |
| Header `message-id` | Azure message ID |
| Header `enqueued-at` | Azure enqueue time in UTC, useful for backtesting |
| Record time | Producer time, used for Kafka retention |

Kafka writes use gzip and all in-sync acknowledgements. The broker flushes each write to disk. The subscription uses PeekLock. Completing a message removes it from this subscription. If Kafka succeeds but Azure completion fails, the same key can appear twice. Deduplicate downstream by source and sequence number. Kafka keeps both records for replay. Repeated failures can cause Azure to dead-letter a message, so monitor the subscription as well.

## VPS commands

Run these in `/home/Github/dsbtrack-build/current`.

```sh
docker compose ps
docker compose logs --tail 20 ingest
docker compose exec kafka /opt/kafka/bin/kafka-get-offsets.sh --bootstrap-server kafka:9092 --topic dsb.raw
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 --describe --topic dsb.raw
df -h /home/Github/dsbtrack/kafka
du -sh /home/Github/dsbtrack/kafka/store/dsb.raw-0
```

The latest offset is the next position in the partition. Sample it twice to check progress. To read one retained XML message without removing it, run:

```sh
docker compose exec kafka /opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server kafka:9092 --topic dsb.raw --partition 0 --offset earliest --max-messages 1
```

To stop or resume live ingestion use `docker compose stop ingest` or `docker compose start ingest`. A later deployment can start a stopped service. For a read-only Azure check use `docker compose run --rm --no-deps ingest -peek`. The live worker may already have drained the subscription.

## Provisioning a fresh host

1. Bind only the project volume's `dsbtrack/data/kafka` directory to `/home/Github/dsbtrack/kafka` persistently. On this host the systemd unit is `home-Github-dsbtrack-kafka.mount`. Verify with `findmnt /home/Github/dsbtrack/kafka`. Create its `store` child on the mounted filesystem, writable by UID 1000. Compose refuses to create a missing source directory.
2. Place `azure.json` outside Git under `/home/Github/dsbtrack/config`. Use a directory owned by root with group 10001 and mode 0750, and a file readable only by UID 10001 (0400). Supply six JSON strings named `Namespace` (hostname only), `Topic`, `Subscription`, `TenantID`, `ClientID` and `ClientSecret`. After rotating credentials restart ingest.
3. Before enabling automatic deployment, start Kafka and create both topics once from the repository root.

```sh
docker compose up -d --wait kafka
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 --create --if-not-exists --topic dsb.raw --partitions 1 --replication-factor 1 --config retention.ms=31536000000 --config cleanup.policy=delete --config segment.ms=86400000 --config retention.bytes=35000000000
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 --create --if-not-exists --topic dsb.netex.changes --partitions 1 --replication-factor 1 --config retention.ms=31536000000 --config cleanup.policy=delete --config segment.ms=86400000 --config retention.bytes=5000000000
docker compose build ingest
docker compose run --rm --no-deps ingest -peek
docker compose up -d ingest
```

One broker runs both Kafka and its KRaft controller. No Kafka port is published on the host. Kafka removes the oldest closed segments asynchronously when the 365-day or size limit is reached. Segments roll daily. The limits are per partition, so keep one partition per topic or recalculate the budgets. The combined 40 GB target excludes indexes, other files and temporary growth between cleanup passes. Topic settings persist in Kafka metadata across container replacements. For an existing topic, use `kafka-configs.sh --alter` to change the limit because `--if-not-exists` skips existing topics. Watch free space and actual growth. A full volume can interrupt ingestion. One replica provides no protection against disk loss. No off-site archive is configured.
