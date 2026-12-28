import http from 'k6/http';
import { check } from 'k6';

export const options = {
  vus: 10,
  iterations: 30,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1500'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';

export default function () {
  const startRes = http.post(
    `${BASE_URL}/api/sandbox/runs`,
    JSON.stringify({ scenarioId: 'payment-webhook-replay' }),
    { headers: { 'Content-Type': 'application/json' } },
  );

  check(startRes, {
    'sandbox accepted 202': (r) => r.status === 202,
  });

  if (startRes.status === 202) {
    const body = startRes.json();
    const runId = body && body.runId;
    if (runId) {
      const getRes = http.get(`${BASE_URL}/api/runs/${runId}`);
      check(getRes, {
        'run lookup 200': (r) => r.status === 200,
      });
    }
  }
}
