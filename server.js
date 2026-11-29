const fastify = require('fastify')({ logger: true });
const { Pool } = require('pg');

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL
});

async function setupDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_users (
      id BIGSERIAL PRIMARY KEY,
      phone_e164 VARCHAR(20) UNIQUE NOT NULL,
      display_name VARCHAR(80),
      username VARCHAR(30) UNIQUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id BIGSERIAL PRIMARY KEY,
      conversation_type VARCHAR(10) NOT NULL
        CHECK (conversation_type IN ('direct', 'group')),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS conversation_members (
      conversation_id BIGINT REFERENCES conversations(id),
      user_id BIGINT REFERENCES app_users(id),
      joined_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (conversation_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id BIGSERIAL PRIMARY KEY,
      conversation_id BIGINT REFERENCES conversations(id),
      sender_id BIGINT REFERENCES app_users(id),
      client_msg_id VARCHAR(100) NOT NULL,
      ciphertext TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (sender_id, client_msg_id)
    );

    CREATE TABLE IF NOT EXISTS message_requests (
      id BIGSERIAL PRIMARY KEY,
      sender_id BIGINT REFERENCES app_users(id),
      recipient_id BIGINT REFERENCES app_users(id),
      status VARCHAR(12) DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'declined')),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (sender_id, recipient_id)
    );

    CREATE TABLE IF NOT EXISTS blocks (
      blocker_id BIGINT REFERENCES app_users(id),
      blocked_id BIGINT REFERENCES app_users(id),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (blocker_id, blocked_id)
    );
  `);
}

fastify.get('/health', async () => {
  const result = await pool.query(
    'SELECT current_database() AS database'
  );

  return {
    status: 'online',
    database: result.rows[0].database,
    service: 'messenger-backend'
  };
});

fastify.post('/register', async (request, reply) => {
  const { phone_e164, display_name, username } = request.body || {};

  if (
    typeof phone_e164 !== 'string' ||
    !/^\+[1-9]\d{7,14}$/.test(phone_e164)
  ) {
    return reply.code(400).send({
      error: 'Enter a valid international phone number, e.g. +2348012345678'
    });
  }

  if (
    typeof display_name !== 'string' ||
    display_name.trim().length < 1 ||
    display_name.trim().length > 80
  ) {
    return reply.code(400).send({
      error: 'Display name must contain 1 to 80 characters'
    });
  }

  if (
    username !== undefined &&
    (typeof username !== 'string' ||
     !/^[a-zA-Z0-9_]{3,30}$/.test(username))
  ) {
    return reply.code(400).send({
      error: 'Username must be 3 to 30 letters, numbers, or underscores'
    });
  }

  try {
    const result = await pool.query(
      `INSERT INTO app_users (phone_e164, display_name, username)
       VALUES ($1, $2, $3)
       RETURNING id, phone_e164, display_name, username, created_at`,
      [phone_e164, display_name.trim(), username || null]
    );

    return reply.code(201).send({ user: result.rows[0] });
  } catch (error) {
    if (error.code === '23505') {
      return reply.code(409).send({
        error: 'Phone number or username is already registered'
      });
    }

    request.log.error(error);
    return reply.code(500).send({ error: 'Registration failed' });
  }
});


async function start() {
  await setupDatabase();

  await fastify.listen({
    port: 3000,
    host: '127.0.0.1'
  });

  console.log('Messaging backend is running on port 3000');
}

start().catch(error => {
  console.error(error);
  process.exit(1);
});
