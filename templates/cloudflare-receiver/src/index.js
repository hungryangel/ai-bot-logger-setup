// SPDX-License-Identifier: MIT
// Worker 엔트리 — 껍데기만. 로직은 src/app.mjs(순수 모듈)에 있고, 테스트는 그쪽을 직접 부른다.

import { createApp } from './app.mjs';

const app = createApp();

export default {
  fetch(request, env, ctx) {
    return app.fetch(request, env, ctx);
  },
  scheduled(controller, env, ctx) {
    return app.scheduled(controller, env, ctx);
  },
};
