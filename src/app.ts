import express, { type Express, type Request, type Response } from 'express';

const app: Express = express();


app.use(express.json());

// app.use('/api/v1', router);

app.get('/', (req: Request, res: Response) => {
  res.send('Hello Rail Buddy!');
});

export default app;