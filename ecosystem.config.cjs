module.exports = {
  apps: [
    {
      name: 'emara-platform',
      script: 'server.ts',
      interpreter: 'node',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '750M',
      kill_timeout: 6000,
      wait_ready: false,
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        SQLITE_DATA_DIR: './data',
      },
    },
  ],
};
