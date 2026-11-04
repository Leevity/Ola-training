/* global __ENV */

import { check, sleep } from 'k6';
import { login, apiPost } from './common.js';

export const options = {
  scenarios: { answers: { executor: 'constant-vus', vus: 20, duration: '2m' } },
  thresholds: { http_req_duration: ['p(95)<300'], http_req_failed: ['rate<0.001'] },
};

export default function () {
  const session = login();
  const attemptId = __ENV.ATTEMPT_ID;
  if (!attemptId) {
    check(null, { ATTEMPT_ID: () => false });
    return;
  }
  const response = apiPost(
    `/learn/attempts/${attemptId}/answers`,
    {
      revision: Number(__ENV.ANSWER_REVISION || 0),
      answers: [{ questionId: __ENV.QUESTION_ID || 'question-1', value: __ENV.ANSWER_VALUE || 'a' }],
    },
    session,
  );
  check(response, { 'answer save succeeds without false conflict': (r) => r.status === 200 });
  sleep(1);
}
