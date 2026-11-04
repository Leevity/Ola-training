import { check, sleep } from 'k6';
import { login, apiGet } from './common.js';

export const options = {
  scenarios: { overview: { executor: 'constant-vus', vus: 50, duration: '2m' } },
  thresholds: { http_req_duration: ['p(95)<400'], http_req_failed: ['rate<0.001'] },
};

export default function () {
  const session = login();
  const response = apiGet('/learn/overview', session);
  check(response, { 'overview succeeds': (r) => r.status === 200 });
  sleep(1);
}
