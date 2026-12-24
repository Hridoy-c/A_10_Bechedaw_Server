import { Router } from 'express';
import { adminRouter } from './admin.ts';
import { categoryRouter } from '../modules/category/category.routes.ts';
import { listingRouter } from '../modules/listing/listing.routes.ts';
import { userSelfRouter } from '../modules/user/user.routes.ts';
import { wishlistRouter } from '../modules/wishlist/wishlist.routes.ts';
import { publicListingRouter } from '../modules/listing/public-listing.routes.ts';
import { sellerApplicationRouter } from '../modules/seller/seller-application.routes.ts';
import { paymentRouter } from '../modules/payment/payment.routes.ts';
import { orderRouter } from '../modules/order/order.routes.ts';
import { reviewRouter } from '../modules/review/review.routes.ts';
import { overviewRouter } from '../modules/overview/overview.routes.ts';
import { homeRouter } from '../modules/home/home.routes.ts';
import { contactRouter } from '../modules/contact/contact.routes.ts';
import { notificationRouter } from '../modules/notification/notification.routes.ts';

const router = Router();

router.use('/admin', adminRouter);
router.use('/listings', listingRouter);
router.use('/categories', categoryRouter);
router.use('/users', userSelfRouter);
router.use('/wishlist', wishlistRouter);
router.use('/seller', sellerApplicationRouter);
router.use('/public/listings', publicListingRouter);
router.use('/orders', orderRouter);
router.use('/payments', paymentRouter);
router.use('/reviews', reviewRouter);
router.use('/overview', overviewRouter);
router.use('/public/home', homeRouter);
router.use('/public/contact', contactRouter);
router.use('/notifications', notificationRouter);

export default router;