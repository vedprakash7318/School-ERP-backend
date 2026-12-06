import express from 'express';
import {
  getPublicSchoolBySlug,
  submitPublicAdmission,
  submitPublicStaffApplication,
  getPublicPlans,
  getPublicLandingData,
  submitPublicEnquiry,
  registerTrialSchool,
} from '../controllers/publicController.js';

const router = express.Router();

// Sales Website: Dynamic Landing Data, Plans, Enquiry & Instant Free Trial Registration
router.get('/landing-data', getPublicLandingData);
router.get('/plans', getPublicPlans);
router.post('/enquiry', submitPublicEnquiry);
router.post('/register-trial', registerTrialSchool);

// Publicly accessible tenant endpoints
router.get('/schools/:slug', getPublicSchoolBySlug);
router.post('/schools/:slug/admission', submitPublicAdmission);
router.post('/schools/:slug/join-staff', submitPublicStaffApplication);

export default router;
