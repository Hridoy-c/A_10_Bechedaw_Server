import { Router } from "express";
import { adminRouter } from "./admin.ts";
import { categoryRouter } from "../modules/category/category.routes.ts";
import { listingRouter } from "../modules/listing/listing.routes.ts";
import { userSelfRouter } from "../modules/user/user.routes.ts";

const router = Router();

router.use('/admin', adminRouter);
router.use('/listings', listingRouter);
router.use('/categories', categoryRouter);
router.use('/users', userSelfRouter);
router.use('/categories', categoryRouter)

export default router;
