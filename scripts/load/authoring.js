/* global __ENV */

import { check, sleep } from 'k6';
import { apiPost, login } from './common.js';

export const options = {
  scenarios: { authoring: { executor: 'constant-vus', vus: 2, duration: '2m' } },
  thresholds: { http_req_duration: ['p(95)<1000'], http_req_failed: ['rate<0.01'] },
};

export default function () {
  const session = login();
  const tenantId = __ENV.TENANT_ID;
  const courseId = __ENV.COURSE_ID;
  if (!tenantId || !courseId) {
    check(null, { TENANT_ID_and_COURSE_ID: () => false });
    return;
  }
  const response = apiPost(
    `/tenants/${tenantId}/authoring/jobs`,
    {
      courseId,
      requirement: 'k6 并发制课租约验证',
      knowledgeIds: [],
      language: 'zh-CN',
    },
    session,
  );
  check(response, {
    'authoring request is accepted or conflicts cleanly': (r) => [200, 201, 409].includes(r.status),
  });
  sleep(1);
}
