import http from 'k6/http';
import crypto from 'k6/crypto';
import { check } from 'k6';

export const options = {
  vus: 20,
  iterations: 200,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<150'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:4000';
const WEBHOOK_SECRET = __ENV.GITHUB_WEBHOOK_SECRET || 'dev-webhook-secret-change-me';

export default function () {
  const deliveryId = `k6-b6-${__VU}-${__ITER}`;
  const payload = JSON.stringify({
    action: 'opened',
    repository: { full_name: 'mergegate-k6/load-test' },
    pull_request: {
      number: __ITER + 1,
      title: 'k6 webhook burst probe',
      body: 'Load test payload',
      head: { sha: 'abcdef1234567890abcdef1234567890abcdef12' },
    },
  });

  const digest = crypto.hmac('sha256', WEBHOOK_SECRET, payload, 'hex');
  const res = http.post(`${BASE_URL}/api/webhooks/github`, payload, {
    headers: {
      'Content-Type': 'application/json',
      'X-GitHub-Event': 'pull_request',
      'X-GitHub-Delivery': deliveryId,
      'X-Hub-Signature-256': `sha256=${digest}`,
    },
  });

  check(res, {
    'accepted with HTTP 202': (r) => r.status === 202,
  });
}
