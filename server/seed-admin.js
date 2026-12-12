#!/usr/bin/env node
require('dotenv').config();
const readline = require('node:readline');
const { stdin, stdout } = require('node:process');
const db = require('./db.js');
const { hashPassword } = require('./auth.js');

function main() {
  const rl = readline.createInterface({ input: stdin, output: stdout });

  rl.question('admin email: ', (email) => {
    email = email.trim();
    rl.question('password (min 12 chars): ', async (password) => {
      rl.close();
      try {
        if (password.length < 12) {
          console.error('password too short');
          process.exit(1);
        }
        const hash = await hashPassword(password);
        const user = db.createUser({ email, passwordHash: hash, role: 'admin' });
        console.log(`created admin ${user.email} (${user.id})`);
      } catch (e) {
        console.error(e.message);
        process.exit(1);
      }
    });
  });
}

main();
