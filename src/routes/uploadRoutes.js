import fs from 'fs';
import express from 'express';
import upload from '../middleware/uploadMiddleware.js';

const router = express.Router();
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024; // 2MB

/**
 * POST /api/upload
 * Supports ?type=logos | students | staff | documents
 * Form-data field: 'file' or 'image'
 */
router.post('/', (req, res) => {
  const uploadHandler = upload.single('file');

  uploadHandler(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        success: false,
        message: err.message || 'File upload failed',
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'No file uploaded. Please provide a file in form-data field "file".',
      });
    }

    const type = req.query.type || req.body.type || 'documents';
    const isImage = req.file.mimetype && req.file.mimetype.startsWith('image/');

    // Store logos and small images as durable Data URLs in DB so ephemeral hosting
    // (Render restarts) and cross-origin frontends (Vercel) never hit /uploads 404s.
    if (isImage && (type === 'logos' || req.file.size <= MAX_INLINE_IMAGE_BYTES)) {
      try {
        const fileBuffer = fs.readFileSync(req.file.path);
        const dataUrl = `data:${req.file.mimetype};base64,${fileBuffer.toString('base64')}`;
        fs.unlink(req.file.path, () => {});
        return res.status(200).json({
          success: true,
          message: 'File uploaded successfully',
          data: {
            url: dataUrl,
            filename: req.file.filename,
            originalName: req.file.originalname,
            mimetype: req.file.mimetype,
            size: req.file.size,
          },
        });
      } catch (readErr) {
        console.error('Inline base64 conversion failed, falling back to URL:', readErr.message);
      }
    }

    const relativeUrl = `/uploads/${type}/${req.file.filename}`;
    const host = req.get('host');
    const absoluteUrl = host ? `${req.protocol}://${host}${relativeUrl}` : relativeUrl;

    return res.status(200).json({
      success: true,
      message: 'File uploaded successfully',
      data: {
        url: absoluteUrl,
        relativeUrl,
        filename: req.file.filename,
        originalName: req.file.originalname,
        mimetype: req.file.mimetype,
        size: req.file.size,
      },
    });
  });
});

export default router;
