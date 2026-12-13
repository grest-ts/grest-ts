// ---------------------------------------------
// THIS FILE IS GENERATED - DO NOT EDIT
// ---------------------------------------------

import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    projects: [
      'packages-libs/auth/auth',
      'packages-libs/auth/oauth',
      'packages-libs/auth/service-auth',
      'packages-libs/auth/service-auth-aws',
      'packages-libs/channels',
      'packages-libs/channels-redis',
      'packages-libs/db/db-dynamodb',
      'packages-libs/docs/api-docs',
      'packages-libs/docs/asyncapi',
      'packages-libs/docs/openapi',
      'packages-libs/job/job',
      'packages-libs/lock/lock',
      'packages-libs/lock/lock-dynamodb',
      'packages-libs/plugins',
      'packages-libs/struct',
      'packages-tooling/testkit/testkit',
      'packages-tooling/testkit/testkit-vitest',
      'packages/common',
      'packages/config/config',
      'packages/config/config-aws',
      'packages/context',
      'packages/discovery/discovery-local',
      'packages/http/http',
      'packages/http/mcp',
      'packages/locator',
      'packages/logger/logger',
      'packages/schema/schema',
      'packages/trace/trace',
      'packages/trace/trace-http',
      'examples/checklist',
      'examples/grest-test',
      'examples/grest-test/vitest.isolated.config.ts',
      'examples/auth/server'
    ]
  }
})
