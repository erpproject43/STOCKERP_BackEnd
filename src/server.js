import app from "./app.js";
import { env } from "./config/environment.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { processEmailOutboxBatch } from "./services/email.service.js";

let server;
let emailWorker;

async function start() {
  try {
    await connectDatabase();
    emailWorker = setInterval(() => {
      processEmailOutboxBatch().catch((error) => console.error("Email outbox worker failed:", error));
    }, 5000);
    emailWorker.unref();
    server = app.listen(env.PORT, () => {
      console.info(`STOCKERP API listening on port ${env.PORT}`);
    });
  } catch (error) {
    console.error("Unable to start STOCKERP API:", error.message);
    process.exitCode = 1;
  }
}

async function shutdown(signal) {
  console.info(`${signal} received; shutting down.`);
  if (emailWorker) clearInterval(emailWorker);
  if (server) await new Promise((resolve) => server.close(resolve));
  await disconnectDatabase();
}

process.on("SIGINT", () => shutdown("SIGINT").then(() => process.exit(0)));
process.on("SIGTERM", () => shutdown("SIGTERM").then(() => process.exit(0)));

start();
