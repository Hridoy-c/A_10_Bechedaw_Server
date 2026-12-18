import 'dotenv/config';
import express, { type Express, type Request, type Response } from 'express';
import cors from 'cors';
import router from './routes/index.ts';

const app: Express = express();

// Base64 product images are uploaded through JSON, so the default 100kb limit is too small.
app.use(express.json({ limit: '20mb' }));
app.use(
  cors({
    origin: process.env.CLIENT_URL ?? 'http://localhost:3000',
    allowedHeaders: ['Content-Type', 'Authorization'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  }),
);

app.use('/api', router);

app.get('/', (req: Request, res: Response) => {
  res.send('Bechedaw API is running');
});

export default app;