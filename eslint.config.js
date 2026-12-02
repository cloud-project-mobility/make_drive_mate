const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');
module.exports = defineConfig([
  expoConfig,
  {
    // These Node harnesses execute the installed compiler. Let tsc verify its
    // declaration API without eslint-plugin-import parsing its generated 9 MB bundle.
    files: ['src/domain/backendSession.test.ts', 'src/domain/notifications.test.ts'],
    settings: {
      'import/ignore': [
        'node_modules[\\\\/]+@?react-native',
        'node_modules[\\\\/]typescript[\\\\/]lib[\\\\/]typescript\\.(?:js|d\\.ts)$',
      ],
    },
  },
  {
    ignores: [
      'dist/**',
      'playwright-report/**',
      'test-results/**',
      'private/**',
      'backend/**',
      '.tools/**',
      'backend-spring/**',
    ],
  },
]);
