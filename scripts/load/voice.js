/* global __ENV, __VU, __ITER */

import { check, sleep } from 'k6';
import http from 'k6/http';
import { BASE_URL, ORIGIN, login } from './common.js';

export const options = {
  scenarios: { voice: { executor: 'constant-vus', vus: 5, duration: '2m' } },
  thresholds: { http_req_duration: ['p(95)<4000'], http_req_failed: ['rate<0.01'] },
};

export default function () {
  const session = login();
  const trainingId = __ENV.TRAINING_ID;
  if (!trainingId) {
    check(null, { TRAINING_ID: () => false });
    return;
  }
  const audio = http.file(new ArrayBuffer(500 * 1024), 'recording.webm', 'audio/webm');
  const response = http.post(
    `${BASE_URL}/api/learn/training/${trainingId}/utterances`,
    {
      clientMessageId: `k6-${__VU}-${__ITER}`,
      durationMs: '1000',
      file: audio,
    },
    {
      headers: {
        origin: ORIGIN,
        'x-ola-client': 'learner',
        'x-ola-context': session.context,
        'x-csrf-token': session.csrf,
      },
    },
  );
  check(response, { 'voice upload returns an application response': (r) => r.status < 500 });
  sleep(1);
}
