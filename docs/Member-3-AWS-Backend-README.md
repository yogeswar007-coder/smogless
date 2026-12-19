# Member 3 — AWS, Backend & Integration
**Folder: backend/api/ + infra/ | Branch: feat/cloud**
Read shared BreathRoute README first. It defines the API and interfaces all teammates use.

## Implementation status

Local M1–M3 integration is complete, including actual live providers and both measured-only historical replays. M4's latest frontend passes its test suite and production build. Start with the [backend guide](../backend/README.md) and [handoff](TEAM_HANDOFF.md). See the [runbook](../BACKEND.md) for integration and deployment steps. AWS SAM template validation and build passed; deployment and Amplify connectivity remain unverified.

## Mission
Build a dependable AWS-backed application that connects real air-quality ingestion, route retrieval, exposure scoring and the frontend. You own deployment and coordination of the contracts, not M1's scientific logic or M2's routing logic.

## Deliverables
- `ingest_handler.py`: scheduler-triggered Lambda, calls M1 adapters and persists immutable snapshots.
- `compare_handler.py`: validates requests, loads snapshots, calls M2 routes + M1 scoring and returns all departure options.
- `context_handler.py`: current/replay context, station points, optional model grid and validation.
- `cache.py`: snapshot and route cache interfaces; local fixtures adapter for development.
- `infra/`: repeatable setup/deploy commands or a small SAM template, IAM roles, table definitions, EventBridge schedule, API Gateway configuration.
- `.env.example`, API schema/fixtures, smoke tests, AWS logs + architecture documentation.
- Coordinate Amplify deployment with M4. M4 owns frontend source; you own the service/security integration.

## Architecture
Browser → Amplify Hosting (static React site) → HTTPS API Gateway → scoring Lambda.
EventBridge Scheduler → ingestion Lambda → DynamoDB (snapshots and route cache).
Scoring Lambda → ORS for new candidate queries; calls pure Python functions from M1/M2.
Optional S3 bucket for large recorded data/artifacts. Do not add Step Functions, containers, AI or extra services unless essential.

### 1. Establish contracts and access (first 90 minutes)
- Pick one AWS account/region and obtain access through the organizer-approved account/credits. Verify Lambda, API Gateway, DynamoDB, EventBridge Scheduler and Amplify access. Enable MFA, avoid sharing root credentials; use individual scoped IAM identities/roles and approved process. Set a small budget alert and review usage (alerts are not spending caps).
- Validate a hello-world Lambda HTTP endpoint and browser CORS with M4. Choose Python version and consistent requirements with M1/M2; pin versions. Use plain Python requests/httpx/numpy only if needed, package compatible with runtime; avoid heavy native dependencies if unnecessary.
- Freeze shared compare/context contract and provide M4 the synthetic JSON fixture immediately. Agree on pilot bounds, date, methods, max route length, errors, replay manifest, secret handling. Provide a local mode that calls the exact same scoring modules without AWS.
- Backend keys for OpenAQ/ORS are only in Lambda environment/approved secret store (never commit; never frontend VITE_ variables). Check provider limits and terms.

### 2. Snapshot ingestion and storage
- Scheduler fires about hourly (initial choice, tune after quota review). Ingestion Lambda calls M1 fetchers and validates station age, coordinates, units, curve timestamps before writing. Never overwrite a good snapshot with a failed refresh. Store fetched_at, anchor, data_mode, provenance, model_version, status and coverage. Store an immutable snapshot by ID plus pointer to latest successful snapshot; update pointer only after successful write.
- Plan simple DynamoDB single table or two tables. Example keys: PK SNAPSHOT#id / SK META or chunk key; PK LATEST#pilot / SK META; PK ROUTE#hash / SK V1. Candidate cache key = normalized endpoints + mode/access profile + adapter version, not departure time. Set expiry on disposable cache records; explicitly check stale timestamp; DynamoDB TTL cleanup is not immediate. Keep payload under item size constraints; split data or move big fixtures to S3. Use stable snapshot IDs and idempotent writes.
- Recorded datasets have a manifest: original measured times/forecast issued times, source, license, snapshot ID, replay ID, route provenance. Synthetic fixtures marked synthetic. Support local replay without cloud secrets. Don't silently substitute a historical sample for live mode.
- Add CloudWatch structured logs for request_id, elapsed_ms, provider status, cache hit and snapshot age, not exact private endpoints or secrets.

### 3. HTTP API and integration
Implement shared POST /v1/compare and GET /v1/context. Example flow:
1. Validate coordinates, mode, date and replay_id; enforce bbox and max route distance (agree with M2, e.g. up to 10 km) to constrain abuse/cost.
2. Pick requested live/replay snapshot; reject unsupported coverage with typed error. For recorded mode use recorded routes when available, otherwise explicitly distinguish route geometry retrieval from historical pollution inputs.
3. Load candidate cache or call M2 provider adapter once. No provider request for slider events.
4. Calculate 8 options at 06:00, 06:30 ... 09:30 IST; convert to UTC. Score each route with M1 and pass to M2 ranking helper. Keep null for unavailable estimates. Return IDs, geometry once, scores per time and warnings. Scope/payload bounded; optional context grid can be fetched separately.
5. Include metadata and assumptions, route provenance and validation. In context return pilot bounds, stations, optional grid/time and M1 validation report.
6. CORS only for approved localhost and deployed frontend origin; handle OPTIONS. Set timeout/retry with backoff for transient provider errors; honor 429, use bounded retries, no infinite loop. Rate-limit API and set sensible reserved concurrency if allowed; only store necessary coordinates and don't collect identity.

HTTP error examples in shared README; ensure UI receives useful messages. Add a smoke endpoint or check command if useful. No authentication/user database required for this bounded demo, but explain limits.

### 4. Deployment checklist
- Use one repeatable deployment path: AWS SAM or a compact manual runbook, not multiple frameworks. Deploy ingestion and scoring/context handlers with environment config. Grant narrowly scoped table read/write permissions; scheduler execution role can invoke ingestion only. API Gateway integrates scoring/context handlers; configure CORS and throttling.
- Create scheduler, invoke ingestion manually, verify real snapshot record and last success. Trigger scheduled/test event and verify logs. Set a sensible refresh interval and budget. If cloud ingestion not ready, ship recorded mode and a manual ingestion run first; don't claim scheduler is running until verified.
- Deploy Amplify build from frontend directory; set public API base URL and allowed origin. No secrets in frontend. Confirm browser requests to deployed API. Test from a fresh/incognito session.
- After demo, disable schedule and tear down unused resources where appropriate; retain only what hackathon rules require. Document billing risks, verify current service pricing/account entitlements, and avoid unbounded public endpoints.

Official reading: [AWS Lambda/API Gateway integration](https://docs.aws.amazon.com/lambda/latest/dg/services-apigateway-tutorial.html), [EventBridge Scheduler](https://docs.aws.amazon.com/scheduler/latest/UserGuide/what-is-scheduler.html), [DynamoDB](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Introduction.html), [Amplify Hosting](https://docs.aws.amazon.com/amplify/latest/userguide/welcome.html). These are suggested services; actual account and quotas must be tested.

## Acceptance tests
- [ ] Local compare response matches shared schema; invoke synthetic fixture and actual recorded fixture.
- [ ] Missing/stale snapshot, unavailable score, invalid bbox, provider timeout and no route handled.
- [ ] Cache hit observed; changing slider doesn't trigger requests; changing endpoints/mode fetches fresh candidates.
- [ ] API returns all valid time slots with route geometry once; coordinates/timestamps validated.
- [ ] Deployed UI successfully calls actual HTTPS API; no credentials in public repo/build/logs.
- [ ] DynamoDB contains a real or explicitly recorded snapshot, with provenance; scheduler/ingestion log verified.
- [ ] Deployment steps reproducible, account access and budget guardrails documented.
- [ ] Show meaningful evidence of AWS service use in demo, not just screenshots of resources.

## Coordination and milestones
Fri first 90 min: AWS hello world, API contract and fixture. Fri 8 PM: local API skeleton and cache. Fri 11 PM: end-to-end compare + context with M1/M2/M4; resolve contract errors. Sat noon: deployed API and ingestion/cache + frontend CORS. Sat 6 PM: repeatability, logs, errors, cloud screenshots. Sun: fresh smoke test + deployment docs, coordinate submit buffer.

**Learning target:** understand event-driven serverless architecture, IAM least privilege, idempotent refreshes, caching keys/TTL, CORS, API error contracts and observability. Be able to explain why this architecture reduces provider calls and handles failure.
