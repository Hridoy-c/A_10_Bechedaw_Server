import { Router } from 'express';
import { adminRouter } from './admin.ts';
import { categoryRouter } from '../modules/category/category.routes.ts';
import { listingRouter } from '../modules/listing/listing.routes.ts';
import { userSelfRouter } from '../modules/user/user.routes.ts';
import { wishlistRouter } from '../modules/wishlist/wishlist.routes.ts';
import { publicListingRouter } from '../modules/listing/public-listing.routes.ts';
import { sellerApplicationRouter } from '../modules/seller/seller-application.routes.ts';

const router = Router();

router.use('/admin', adminRouter);
router.use('/listings', listingRouter);
router.use('/categories', categoryRouter);
router.use('/users', userSelfRouter);
router.use('/wishlist', wishlistRouter);
router.use('/seller', sellerApplicationRouter);
router.use('/public/listings', publicListingRouter);

export default router;