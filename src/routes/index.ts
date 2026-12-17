import { Router } from "express";
import { userRouter } from "../modules/user/user.routes.ts";
import { sellerRouter } from "../modules/seller/seller.routes.ts";


const router = Router();

router.use('/user', userRouter);
router.use('/seller', sellerRouter);

export default router;