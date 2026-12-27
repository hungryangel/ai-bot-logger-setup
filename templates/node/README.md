# One site on Node.js and SQLite

[한국어](#한국어) · [Studio](../../docs/diagnosis.md) · [Referral contract](../referral/README.md)

## Five-minute local check

Use a recent Node.js 24 release. The CLI uses built-in `node:sqlite`, which can print an experimental warning. Run from the extracted project root. There is no `npm install` step, account requirement or automatic migration of a remote database.

1. **Try the wizard.** Run `node scripts/serve.mjs`, open [127.0.0.1:8787](http://127.0.0.1:8787), compare pages or try the sample, then stop it with Ctrl+C.
2. **Initialize one site.** Use the exact canonical origin and a public landing path. The example is fictional. Replace it before collecting.

```sh
node scripts/serve.mjs init https://orbit.example/ai
node scripts/serve.mjs --live
```

3. **Verify locally.** In another terminal in the same directory run `node scripts/serve.mjs verify`. The intended result is `Self-test 200 · stored=false · counted=false`. This sends one authenticated synthetic event to the local receiver. Use a trusted loopback port, the same state directory and the same `--port` for both commands. A positive self-test says nothing about site delivery.
4. Open **Visits**. Enter `READ_API_TOKEN` from the private configuration in that browser only. The token field is cleared on submission. The local report uses seven KST dates for bots and today for referral evidence. An unmeasured day is never presented as a confirmed zero. Leave the server running for collection and maintenance.

The five-minute target covers local startup and the self-test. A real deployment still needs a site-side collector, public route review, operator permission and separate validation. An empty receiver is not a connected site.

## Docker alternative

The build needs a public Node base image. Use a **fresh** named volume for every site and keep it private. Do not mount the source tree as storage.

```sh
docker build -t bot-logger .
docker run --rm -p 127.0.0.1:8787:8787 bot-logger
# Stop the sample, then run the two commands below.
docker run --rm -v logger-data:/data bot-logger init https://orbit.example/ai
docker run --name logger --rm -v logger-data:/data -p 127.0.0.1:8787:8787 bot-logger --live
# In a second terminal
docker exec logger node scripts/serve.mjs verify
```

The Dockerfile pins the multi-platform Node 24 image by digest. Before each release, review [upstream updates](https://docs.docker.com/build/building/best-practices/#pin-base-image-versions), verify both amd64 and arm64 and repeat the isolated startup and restart checks. A digest cannot update itself.

The container runs as `node`. Keep internal and published ports equal. Its configuration is at `/data/state/config.json`. Use private volume access to read the token. Do not print the file into a terminal transcript, publish port 8787 on all interfaces, or give an untrusted container access to this network. Use a dedicated, protected host. Rebuild for runtime security updates.

## Connect a server-side page

**Local Node site with persistent disk.** Use one long-lived logger per process. Call the handler only for a public, unauthenticated GET route after it has returned a Web `Response`. Replace the import and state path as needed.

```js
import {openLogger} from './templates/node/logger.mjs';

const logger = openLogger({dir: process.env.LOGGER_DIR});

export async function publicPage(request) {
  const response = await renderPublicPage(request);
  return logger.observe(request, response);
}
```

`renderPublicPage` represents your existing handler. Use the absolute public request URL and the actual response. Pass a third argument only when you have independently verified the direct client IP at a trusted proxy. The default is an empty value. Do not trust client-supplied forwarding headers. With no usable IP, the logger still counts a declared bot and keeps its identity unchecked. For static files, cache hits or pre-handler redirects this code may never run.

The CLI `--live` process can own the reader and maintenance for the same local directory while an application writes. Alternatively call `logger.maintain()` at startup and once in each UTC 00, 06, 12 and 18 slot from a single owner. Call `logger.close()` on shutdown. SQLite is for modest traffic, one durable local disk, and local locks. It is synchronous. Do not use ephemeral function disks or share a network drive. The response wrapper passes through on logging errors, but synchronous I/O and lock waits can add latency. Set request limits at your own edge. A missing heartbeat, an unknown loss or no site evidence prevents normal closure.

**Vercel-style functions or another Web API host.** Keep state on an always-on receiver. Send only a registry label or recognized manifest request and an explicitly trusted bot IP. Ordinary page visits generate no event. This transport does **not** measure referral arrivals. Connect referrals at the response origin using `observe` or the [separate Worker](../referral/README.md).

```js
import {forwardBot} from './templates/node/collector.mjs';

export async function GET(request) {
  const response = await renderPublicPage(request);
  const outcome = await forwardBot(request, response, {
    site: 'https://orbit.example',
    receiver: 'https://collector.example',
    secret: process.env.INGEST_SECRET
  }).catch(() => 'not_accepted');
  if (outcome === 'not_accepted') console.warn('Logger delivery unconfirmed');
  return response;
}
```

An awaited forward may add up to the network timeout (2 s). If the platform provides a request-lifetime extension, attach that promise there. Do not start an untracked background task. The event uses `velnoc.bot_event.v1`, not the Vercel Log Drain format. The built-in receiver does not accept raw drains or inspect an entire hosting account.

**Nginx in front of a dedicated host.** Proxy just the authenticated event route, over TLS. Example fragment inside a dedicated `server` block after configuring HTTPS, request limits and restricted network access. This does not collect traffic by itself. Supply the header in the trusted site backend, never in browser JS or an unconditional proxy rule.

```nginx
location = /api/ingest {
    limit_except POST { deny all; }
    access_log off;
    client_max_body_size 16k;
    proxy_pass_request_headers off;
    proxy_set_header Host 127.0.0.1:8787;
    proxy_set_header Content-Type $http_content_type;
    proxy_set_header X-Bot-Logger-Secret $http_x_bot_logger_secret;
    proxy_pass http://127.0.0.1:8787;
}
location / { return 404; }
```

Keep Studio and the read endpoints private to the host. The server rejects foreign Host and Origin values. No cross-origin browser access is required. Watch ingress 401, 403, 413, 429 and 5xx counts without retaining raw requests. If the public site never reaches your collector, missing records remain unobservable. For the older nginx/Vector example and collector compatibility see [the guide](../../references/guides.md).

## Data and recovery

- `LOGGER_DIR` defaults to `.bot-logger` in the working directory. Keep it outside any served, committed, synced or built directory. Use permissions 0700/0600 and check ACLs manually on Windows. Each instance binds one canonical origin and landing. Start a fresh directory to change them.
- `config.json` holds separate write, read, rate-salt and handoff keys. The site backend needs only the write key for forwarding. Protect configuration, storage, backups and any proxy logs. Rotate exposed credentials. Do not paste credentials in URLs or issue reports.
- The Node adapter requires a whole registry token, so a label such as `GPTBot-ish` is not normalized to `GPTBot`. Even an exact User-Agent token is just a claim until it is verified. The legacy receiver accepts some looser product strings when called directly. Never equate those counts with verified arrivals.
- `bots.sqlite` uses the existing 1.2.0 receiver schema. It stores daily aggregates, official feed ranges, loss counters and daily keyed rate identifiers, not visitor IPs, raw URLs, complete UAs or cookies. A trusted bot IP is used transiently. Upstream network logs remain the operator's responsibility.
- Outbound feed refresh is **off** by default. Set `REFRESH_FEEDS` to JSON `true` only if access to the official feed endpoints is allowed, then restart. Only the dated Naver fallback can be used while it remains valid without a download. Missing or expired identity checks stay unchecked. `/health` is a receiver check, not delivery evidence.
- `referrals.sqlite` is separate. To count evidence on your own public landing page, set `AI_REFERRALS` to `"on"` after consent and restart. Shared links also need `AI_SLOTS` set to `"on"`. Both default off. Call `logger.offer()` only for a successful public tool response and keep the ordinary URL when it returns `null`. Link offers can change cache behavior. A signed link identifies a shared publication surface, not a person. Unmarked Direct is unknown. See the [exclusions and 28-day retention rule](../referral/README.md).
- Stop writers and maintenance before copying the **whole** state directory to protected storage. Test the copy offline with the same runtime and version. For recovery stop all processes, preserve the failed state, restore the matching private directory and restart. Run `verify` again, then check for site events and missed slots separately. Never open a live D1 export as a fresh local state directory.

## 한국어

1. Node.js 24에서 프로젝트 루트의 `node scripts/serve.mjs`를 실행하고 [로컬 마법사](http://127.0.0.1:8787/)를 엽니다. 예시와 정책을 확인한 뒤 Ctrl+C로 종료합니다.
2. 위 예시의 도메인과 경로를 본인이 관리하는 실제 공개 페이지로 바꾸고 `init`을 한 번, `--live`를 실행합니다. 다른 터미널에서 `node scripts/serve.mjs verify`로 시험합니다. 200과 `stored=false`·`counted=false`가 정상입니다. 5분은 로컬 기동과 연결 시험 목표입니다. 실제 사이트에서 기록이 전송됐다는 뜻은 아닙니다.
3. `.bot-logger/config.json`의 `READ_API_TOKEN`을 비공개 방문 기록 화면에 입력합니다. 파일을 공유하거나 출력하지 마세요. 방문 기록은 최근 한국 날짜 7일, 유입 근거는 오늘 하루 기준입니다. 일 마감에는 해당 사이트의 근거와 UTC 0·6·12·18시 칸의 수신기 기록이 필요합니다.
4. 영구 디스크가 있는 Node에서는 공개 응답에 위 `logger.observe`를 연결합니다. 서버리스 환경에서는 `forwardBot`으로 별도 수신기에 봇·선언 파일 이벤트만 보냅니다. Nginx 예시는 외부에 쓰기 경로만 여는 프록시입니다. Vercel 원시 Drain 수신과 정적 파일 전체 계측은 제공하지 않습니다.
5. `REFRESH_FEEDS`는 기본 `false`입니다. 원격 갱신을 켜려면 외부 접속을 검토하고 재시작하세요. IP 판정에 필요한 정보가 없을 때는 미확인으로 둡니다. 원 방문자 주소·전체 UA를 저장하지 않으며 한도 제어용 일별 가명키와 공식 피드 대역은 비공개 장부에 남습니다.
6. 동의 후 `AI_REFERRALS`를 `"on"`으로 바꾸면 원본 응답 연동에서 추천 표식을 별도 집계합니다. `AI_SLOTS`는 추가 선택입니다. 공유 링크와 헤더만으로 특정 사람, 추천 확정, 예약 전환을 판정하지 않습니다. 표식 없는 직접 유입은 미식별입니다. 전체 상태 폴더를 백업·복구할 때는 기록과 유지관리 프로세스를 먼저 멈추세요.
