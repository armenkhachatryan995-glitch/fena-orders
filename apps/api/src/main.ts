import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { loadEnv } from './config/env';
import { configureApp } from './configure-app';

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const app = await NestFactory.create(
    AppModule.register({ systemTools: env.ENABLE_SYSTEM_TOOLS }),
  );

  configureApp(app);
  app.enableCors({ origin: env.WEB_ORIGIN });
  app.enableShutdownHooks();

  const openApi = new DocumentBuilder()
    .setTitle('Fena Orders API')
    .setDescription('Orders, simulated payments, expiry and refunds.')
    .setVersion('0.1.0')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, openApi));

  await app.listen(env.API_PORT);
  new Logger('Bootstrap').log(`API listening on http://localhost:${env.API_PORT} (docs: /docs)`);
}

void bootstrap();
