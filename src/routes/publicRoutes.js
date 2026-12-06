import express from 'express';
import {
  getPublicSchoolBySlug,
  submitPublicAdmission,
  submitPublicStaffApplication,
  getPublicPlans,
  submitPublicEnquiry,
  registerTrialSchool,
} from '../controllers/publicController.js';

const router = express.Router();

// Sales Website: Plans, Enquiry & Instant Free Trial Registration
router.get('/plans', getPublicPlans);
router.post('/enquiry', submitPublicEnquiry);
router.post('/register-trial', registerTrialSchool);

// Publicly accessible tenant endpoints
router.get('/schools/:slug', getPublicSchoolBySlug);
router.post('/schools/:slug/admission', submitPublicAdmission);
router.post('/schools/:slug/join-staff', submitPublicStaffApplication);

export default router;
