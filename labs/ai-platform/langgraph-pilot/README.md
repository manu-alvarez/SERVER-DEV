# Synthetic incident pilot

Runs locally with no model, external calls, real alerts or production access. Requires Python 3.13 (tested).

```sh
python -m pip install -r requirements.txt
python -m unittest -v
```

The test reopens SQLite between an approval request and its response. Approval creates one local outbox entry; rejection creates none. Replaying a synthetic incident reuses the recorded decision. Nothing sends or consumes outbox entries. If integrated later, use independently authenticated incident IDs and approval decisions and enforce idempotency at the notification endpoint.
