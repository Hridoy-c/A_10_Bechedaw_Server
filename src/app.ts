import 'dotenv/config';
import express, { type Express, type Request, type Response } from 'express';
import cors from 'cors';
import router from './routes/index.ts';

const app: Express = express();


app.use(express.json());
app.use(cors({ origin: process.env.CLIENT_URL }));

app.use('/api/v1', router);

app.get('/', (req: Request, res: Response) => {
  res.send('Hello Rail Buddy!');
});

export default app;