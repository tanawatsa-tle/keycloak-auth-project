import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { HttpErrorFilter } from "./http/controller.js";

export async function createApp({ controllers, frontendUrl, sessionMiddleware, httpsOptions }) {
  class AppModule {}
  Module({
    controllers: controllers.map(({ controller }) => controller),
  })(AppModule);

  const app = await NestFactory.create(AppModule, { forceCloseConnections: true, httpsOptions });
  app.enableCors({ origin: frontendUrl, credentials: true });
  app.use(sessionMiddleware);
  app.useGlobalFilters(new HttpErrorFilter());
  app.enableShutdownHooks();

  const swagger = new DocumentBuilder()
    .setTitle("Hospital API")
    .setVersion("1.0")
    .addCookieAuth("keycloak.sid", { type: "apiKey", in: "cookie" }, "session")
    .addBearerAuth({ type: "http", scheme: "bearer", bearerFormat: "JWT" }, "his")
    .build();
  SwaggerModule.setup("docs", app, () => SwaggerModule.createDocument(app, swagger));

  return app;
}
