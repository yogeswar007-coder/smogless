# Smogless · Member 3 backend

Smogless is the working name for a Delhi pilot comparing estimated PM2.5 exposure across candidate routes and departure times. The bundled demo uses invented observations, lines and scores for frontend development. It cannot guide travel or health decisions.

## Team resources

Read the [backend guide](backend/README.md) for setup, request flow and troubleshooting. See the [living backend handoff](docs/TEAM_HANDOFF.md) for integration responsibilities and example UI states. With the server running, use [Swagger UI](http://127.0.0.1:8080/docs), [OpenAPI JSON](http://127.0.0.1:8080/openapi.json) and [health](http://127.0.0.1:8080/health). The local documentation uses bundled swagger-ui-dist 5.36.0 assets under [Apache 2.0](docs/swagger/LICENSE).

Run `python3 backend/package_local.py` to refresh the local-only team ZIP after updating the handoff. It excludes credentials, local databases, deployment scripts and live or recorded datasets. Keep the whole extracted directory together so the server can load the reference docs.

## Local demo

Start with Python 3.12 from the project root (3.10 is the minimum: the air-quality modules in `backend/air/` need it; on 3.9 only the synthetic demo runs). No credentials or package installation are required for the demo.

```sh
python3 backend/local.py
```

Open [the local API console](http://127.0.0.1:8080/) on this computer. Pick Run, Walk or Cycle to POST a comparison. Select View stations to GET the context. Expand Request and Response JSON to inspect what the frontend sends and receives. These are synthetic test cases. All three modes reuse the same two lines with illustrative durations and a fixed placeholder breathing rate. They do not establish that any path is usable for a given activity.

Press Control+C in the server terminal to stop it. Use `python3 backend/local.py --port 8081` to choose a different port.

Open [request metrics](http://127.0.0.1:8080/metrics) for local status counts, rate limits, cache outcomes and recent handler latency. The three /v1 operations share 2 requests per second with a burst of 10. Change these with `--rate` and `--burst`. See [Phase 3 in the handoff](docs/TEAM_HANDOFF.md#phase-3--traffic-limits-and-monitoring) for retry behavior and [benchmark results](docs/benchmark.json).

Run the checks separately

```sh
python3 backend/smoke.py
(cd backend && python3 -m unittest discover -s tests)
python3 backend/benchmark.py
```

From another terminal in the root

```sh
curl 'http://127.0.0.1:8080/v1/context?data_mode=synthetic'
curl -H 'Content-Type: application/json' --data-binary @backend/fixtures/request.json http://127.0.0.1:8080/v1/compare
```

Member 4 can use [request](backend/fixtures/request.json), [compare](backend/fixtures/compare.json) and [context](backend/fixtures/context.json) directly. Set VITE_API_BASE_URL to http://127.0.0.1:8080 and serve the UI from http://localhost:5173. Set ALLOWED_ORIGIN in the server process for a different exact origin. Environment variables are read from the process, with no dotenv loader.

## HTTP contract

- GET /v1/context accepts data_mode (live by default, recorded or synthetic) and replay_id for recorded only. Response includes station observations, UTC coverage, provenance and [west,south,east,north] pilot_bounds. Null validation or grid means unavailable.
- POST /v1/compare takes the same selection in JSON plus start and end as distinct [longitude, latitude] arrays, mode (walk, run, cycle), date_local (YYYY-MM-DD in India). Provisional bounds are [77.17,28.57,77.26,28.66]. Any candidate over 10 km rejects the comparison. Synthetic supports all three modes for the saved endpoints and date only.
- Join options[].scores to routes by route_id. Each response covers 06:00–09:30 IST in eight half-hour slots. Switch locally. Distances are metres, duration seconds, PM2.5 µg/m³ and dose µg. Use data_mode and warnings visibly. Null dose means unavailable. Hide null reduction_pct and detour_s. Show incomplete coverage when incomplete is true. A single candidate has no comparison.
- Errors contain request_id and error with code and message. Handle 400 malformed input, 422 unsupported trip or coverage, 429 throttling or quota, 502 upstream failure and 503 missing or stale data. For local `rate_limited` errors wait the seconds in `Retry-After`. For provider `quota` avoid automatic retries. Infrastructure throttling may respond before Lambda. No automatic replay fallback.

## Integration agreement to confirm

See [adapters.py](backend/api/adapters.py) for the import boundary. Add pinned provider dependencies to backend/requirements.txt. The synthetic path uses [mock adapters](backend/api/synthetic.py) without importing the real provider modules.

1. Member 1 supplies air.providers.fetch_snapshot() and air.exposure.score_route(route, departure_utc, mode, snapshot). Use the snapshot shape in [synthetic.json](backend/fixtures/synthetic.json), UTC strings, unique immutable IDs, normalized pm25_ug_m3, public source attribution, assumptions keyed by mode and optional validation. Supply at least two distinct stations (target three or more), observations within three hours of fetch, and continuous hourly coverage through last arrival. Live fetches expire after two hours. Return the score fields in compare.json with null dose if unavailable.
2. Member 2 supplies routing.provider.get_candidate_routes(start, end, mode) with 1–3 normalized LineStrings and segments, and routing.rank.rank_candidates(routes, scores) returning fastest_route_id and lowest_dose_route_id (null when unavailable). Bump ROUTER_VERSION when routing changes. Provider adapters should set short timeouts (e.g. four seconds), raise TimeoutError or urllib HTTPError for retries and quota handling, and keep credentials out of exceptions and logs.
3. For historical replay, follow the [recorded dataset contract](docs/TEAM_HANDOFF.md#phase-2--recorded-datasets). No real recording is bundled. Run `python3 backend/local.py import-replay --bundle /path/to/recording.json`, then refresh the console to select it. [GET /v1/replays](http://127.0.0.1:8080/v1/replays) lists validated recordings. Bundles can use saved scores or team modules.

The two actual December 17 ORS recordings have been imported on the integration machine. To reproduce from the approved local M1/M2 handoff, import `m2_recorded_ors_lodhi_india_run.json` and `m2_recorded_ors_khan_safdarjung_run.json` using the command above. Each replay uses three real routes and eight departures. Historical measurement intervals and retrieval timestamps are preserved, and `forecast_issued_at_utc` is null for measured-only data. The backend provides the saved endpoints and mode in context.

With the local server running, start the frontend in a second terminal:

```sh
cd frontend
VITE_API_BASE_URL=http://127.0.0.1:8080 VITE_DATA_MODE=live npm run dev
```

Try [the primary recorded trip](http://localhost:5173/?data=recorded&replay=dec17-lodhi-india-run-ors&start=lodhi-garden&end=india-gate&mode=run) or [a live trip](http://localhost:5173/?data=live&start=lodhi-garden&end=india-gate&mode=run). The live morning is selected from the current anchor and forecast bounds. The live snapshot expires after two hours, so run ingestion again if needed. Both replay links use the explicitly recorded Dec 17 date and actual Dec 19 routes.

## Local data integration

The local launcher shares a SQLite database at `.local/smogless.sqlite3` between processes. It ignores TABLE_NAME and does not connect to DynamoDB. Synthetic and recorded requests read snapshots from fixtures. Synthetic route candidates use a separate cache key per scenario. Recorded routes come directly from the supplied bundle. In live mode, a missing or stale snapshot returns HTTP 503. Live routing and scoring require the modules above. The default server revalidates the synthetic dataset each hour and keeps the last working version on a failed refresh. See [health](http://127.0.0.1:8080/health) for refresh status. Use `--refresh off` to disable or `--interval 10` to test synthetic scheduling more frequently. For automatic provider calls, start the server with `python3 backend/local.py --refresh live` only after configuring Member 1's provider. For one manual refresh, run either command below in another terminal.

```sh
# With Member 1's provider installed and its environment configured
python3 backend/local.py ingest

# Alternatively, import a fresh, normalized live snapshot JSON from Member 1
python3 backend/local.py ingest --snapshot .local/snapshot.json
```

The import expects the snapshot object itself, without an enclosing bundle. Never relabel a synthetic or recorded file as live. Both commands check coverage, timestamps, units and station availability before publishing. Failure leaves the last successful snapshot intact. An unsuccessful scheduled cycle retries after the configured interval. Real route geometry remains in the ignored local database, so use public test endpoints. Expired routes are ignored on read and cleaned on the next write. SQLite retains up to 256 route sets. Historical snapshots remain on disk.

## AWS architecture and runbook

Amplify React UI → HTTP API Gateway → API Lambda → DynamoDB and Member 2 routing on cache misses. EventBridge Scheduler → ingestion Lambda → immutable snapshot followed by a conditional latest pointer. The cache checks expiry before DynamoDB TTL cleanup. Candidates expire after one hour. A snapshot must cover a morning plus at least 30 minutes of travel. Compare checks actual last arrival. Oversized documents fail closed at a conservative 390 KB encoded limit. Split larger datasets before deployment. Lambdas emit structured CloudWatch logs without coordinates or provider keys.

Use an approved account with MFA and a scoped identity. Check credits, regional availability and quotas, set a budget alert, and verify the account before deploying. Public access can incur costs despite CORS, throttling and budget alerts. No authentication is included. Use Python 3.12, AWS CLI and SAM CLI. For AWS Projects, check Overview → Additional Info in AWS Settings for the assigned region. On the prepared Mac, `infra/env.sh` selects its separate profile configuration. On the Linux development machine with an IAM user signed in via `aws login --profile smogless`, use the normal CLI profile and the assigned region, such as `ap-south-1`.

```sh
export AWS_PROFILE=smogless
export AWS_DEFAULT_REGION="$(aws configure get region --profile "$AWS_PROFILE")"
aws sts get-caller-identity
sam validate --lint --template-file infra/template.yaml
sam build --template-file infra/template.yaml
sam deploy --guided --stack-name smogless-demo --region "$AWS_DEFAULT_REGION" --capabilities CAPABILITY_IAM
```

Keep ScheduleState DISABLED and keys blank for the first synthetic deployment. Avoid saving secret parameters to SAM config. Use the BaseUrl output to run `python3 backend/smoke.py "$BASE_URL" http://localhost:5173` after assigning BASE_URL. Inspect API logs with `sam logs -n Api --stack-name smogless-demo`.

Monitoring: both Lambdas send X-Ray traces (CloudWatch → X-Ray traces → Trace map). The `DashboardUrl` output opens the `smogless-demo-health` dashboard: requests, 4xx/5xx, p50/p95 latency, Lambda errors and duration, the hourly ingest and DynamoDB use. The `smogless-demo-api-5xx` alarm fires at 5 or more server errors in 5 minutes. For a cost alert, pass `BudgetEmail` (and optionally `BudgetMonthlyUsd`, default 25) at deploy time. The budget counts usage before credits, so it still warns while credits keep the bill at $0. Pass the email on the command line rather than saving it to SAM config. If you deploy with `RuntimeBoundaryArn` set, that boundary must also allow `xray:PutTraceSegments` and `xray:PutTelemetryRecords`, or traces are dropped.

`SignInLocalDevelopmentAccess` authorizes CLI sign-in. The deploying identity also requires permissions for CloudFormation stack and S3 artifact operations, SAM-created IAM roles and the Lambda, API Gateway, DynamoDB, EventBridge Scheduler and CloudWatch resources defined in the template. Review the account's deployment role before running `sam deploy`. `FrontendOrigin` accepts comma-separated exact allowed origins, e.g. `http://localhost:5173,https://your-amplify-domain.amplifyapp.com`. The API exposes `Retry-After`, `X-Request-ID` and `X-Route-Cache` to those origins.

### Personal-account scoped deployment (Mumbai)

The prepared Linux IAM user uses a temporary CLI session with profile `smogless`. For this deployment, the `smogless-demo` stack will create a dedicated DynamoDB table, two Lambda functions, an HTTP API and a named hourly schedule. Generate the two account-specific managed policy documents from the repository root using the signed-in IAM user's account ID:

```sh
BREATHROUTE_ACCOUNT=$(aws sts get-caller-identity --profile smogless --region ap-south-1 --query Account --output text)
python infra/prepare_deployment_policies.py --account-id "$BREATHROUTE_ACCOUNT" --region ap-south-1
```

An administrator creates two customer-managed IAM policies using the generated JSON under `.local/aws-deployment/`. Name them exactly `BreathRouteRuntimeBoundary` and `BreathRouteDeployment`. Attach only `BreathRouteDeployment` to `breathroute-deployer`, along with its existing `SignInLocalDevelopmentAccess`. SAM applies the boundary to all three generated runtime roles, while each role retains its own permissions from the template. The boundary limits runtime permissions to project-table item access, project Lambda logs and ingestion invocation. The deployment policy grants project stack/resource management and deployment artifact storage; API Gateway management is regional because its HTTP API IDs are assigned during creation. The policy is prepared for this template and requires cloud verification. Do not attach general IAM administrator permissions merely to bypass a deployment error.

After IAM permissions are configured, sign in again as the deployment user if needed. Reserve the dedicated private S3 artifact bucket and verify its default public-access block:

```sh
BREATHROUTE_BUCKET="smogless-artifacts-${BREATHROUTE_ACCOUNT}-ap-south-1"
aws s3api create-bucket --bucket "$BREATHROUTE_BUCKET" --region ap-south-1 \
  --create-bucket-configuration LocationConstraint=ap-south-1 --profile smogless
aws s3api get-public-access-block --bucket "$BREATHROUTE_BUCKET" --profile smogless
```

For the first deployment, build and explicitly supply the bucket and runtime boundary. Default parameters keep the scheduler disabled and provider keys empty. Review the proposed change set before answering the confirmation prompt:

```sh
sam build --template-file infra/template.yaml
sam deploy --template-file .aws-sam/build/template.yaml \
  --stack-name smogless-demo --profile smogless --region ap-south-1 \
  --s3-bucket "$BREATHROUTE_BUCKET" --s3-prefix smogless-demo \
  --capabilities CAPABILITY_IAM --confirm-changeset \
  --parameter-overrides "RuntimeBoundaryArn=arn:aws:iam::${BREATHROUTE_ACCOUNT}:policy/BreathRouteRuntimeBoundary"
```

Proceed to the live-provider verification steps below after the synthetic deployment succeeds. The dedicated bucket is outside the application stack, so include it in post-hackathon cleanup after confirming it contains only the project's artifacts. Source terms must permit any real historical data included in a public deployment.

For an explicitly permitted cloud recording, stage the reviewed replay JSONs under the ignored `backend/fixtures/recorded/` directory before building. The deployed `/v1/replays` catalog will list validated files there. For public validation evidence, use the versioned aggregate summary at `backend/fixtures/validation/station_validation_summary_v2.json`, reproducible from the recorded station-hours with `python -m backend.air.validate INPUT.json REPORT.json --summary-output backend/fixtures/validation/station_validation_summary_v2.json`. Set the SAM `ValidationReportPath` parameter to `fixtures/validation/station_validation_summary_v2.json`; ingestion attaches the summary to each live snapshot, including the actual evaluation period, sample count, MAE, RMSE and sources. The individual evaluation rows remain in the local report. The original full-report format is also supported for local research. Use recorded data within applicable provider permissions. `RunSpeedKmh` defaults to 8, and the response reports the pace consistent with the actual route timings.

Once the provider modules are packaged, rebuild and redeploy with keys supplied securely to the NoEcho parameters. Only Lambda receives keys. Restrict access to function configuration. Assign the IngestionFunction output to INGEST_FUNCTION and run

```sh
aws lambda invoke --function-name "$INGEST_FUNCTION" /dev/stdout
sam logs -n Ingest --stack-name smogless-demo
curl "$BASE_URL/v1/context?data_mode=live"
```

Verify snapshot ID, timestamps, attribution and a real comparison. Check the second request logs cache_hit. Only then redeploy with ScheduleState ENABLED and verify the next hourly refresh. Check provider limits before enabling. On 20 December, the Mumbai stack, hourly refresh, live comparison and public aggregate validation report were verified. See the [M1 progress log](docs/Member-1-Progress.md) for the measured results.

Connect the completed Member 4 frontend to Amplify Hosting, build with npm ci and npm run build from frontend/ and publish dist for Vite. Set the public VITE_API_BASE_URL and VITE_DATA_MODE. Redeploy the SAM stack with FrontendOrigin containing the exact Amplify HTTPS origin without trailing slash and the local development origin if needed. Repeat smoke.py with that origin and test a fresh browser session.

After judging disable the schedule, preserve required records, remove unused Amplify hosting and review log retention. Run `sam delete --stack-name smogless-demo --region "$AWS_DEFAULT_REGION"` only when ready to delete the stack including its table. Check remaining resources and charges.
