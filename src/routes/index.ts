import { Router } from "express";
import { adminRouter } from "./admin.ts";


const router = Router();

router.use('/admin', adminRouter);

export default router;
