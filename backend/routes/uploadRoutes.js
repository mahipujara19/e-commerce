import { randomUUID } from 'node:crypto'
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import express from 'express'
import { body, query } from 'express-validator'
import { adminOnly, protect } from '../middleware/authMiddleware.js'
import { validate } from '../middleware/validate.js'
import { ApiError, sendSuccess } from '../utils/apiResponse.js'

const router = express.Router()

const ALLOWED_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

export const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024 // 5 MB
const UPLOAD_URL_TTL_SECONDS = 60
const VIEW_URL_TTL_SECONDS = 300
// Only keys this route itself generates: products/<timestamp>-<uuid>.<ext>. Nothing else in the bucket is reachable.
const KEY_PATTERN = /^products\/\d{13}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/

const region = () => process.env.AWS_REGION || 'ap-southeast-2'

// No static keys: the SDK falls back to the EC2 instance role (IMDSv2), which is the recommended setup.
const s3 = new S3Client({
  region: region(),
  ...(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
    ? {
        credentials: {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID,
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        },
      }
    : {}),
})

const bucketOrFail = () => {
  const bucket = process.env.AWS_S3_BUCKET
  if (!bucket) throw new ApiError(503, 'Image uploads are not configured')
  return bucket
}

// Product images are managed by admins (see productRoutes), so only admins may upload or view raw objects.
router.use(protect, adminOnly)

// GET /api/uploads/view-url?key=products/<timestamp>-<uuid>.png
router.get(
  '/view-url',
  query('key').isString().matches(KEY_PATTERN).withMessage('Invalid object key'),
  validate,
  async (req, res, next) => {
    try {
      const command = new GetObjectCommand({
        Bucket: bucketOrFail(),
        Key: req.query.key,
        // Served as an image only, never sniffed into HTML or script.
        ResponseContentType: `image/${req.query.key.endsWith('.jpg') ? 'jpeg' : req.query.key.split('.').pop()}`,
      })
      const viewUrl = await getSignedUrl(s3, command, { expiresIn: VIEW_URL_TTL_SECONDS })
      res.set('Cache-Control', 'no-store')
      return sendSuccess(res, { data: { viewUrl, expiresIn: VIEW_URL_TTL_SECONDS } })
    } catch (error) {
      return next(error)
    }
  },
)

// POST /api/uploads/presigned-url
router.post(
  '/presigned-url',
  [
    body('contentType').isIn(Object.keys(ALLOWED_TYPES)).withMessage('Invalid file type. Only JPEG, PNG, and WebP images are allowed.'),
    body('fileSize').isInt({ min: 1, max: MAX_FILE_SIZE_BYTES }).withMessage('File too large. Maximum allowed size is 5 MB.').toInt(),
  ],
  validate,
  async (req, res, next) => {
    try {
      const { contentType, fileSize } = req.body
      const bucket = bucketOrFail()
      const key = `products/${Date.now()}-${randomUUID()}.${ALLOWED_TYPES[contentType]}`

      // Content-Type and Content-Length are part of the signature, so S3 rejects a PUT whose type or size differs
      // from what was declared here: the 5 MB limit is enforced by S3, not only by this check.
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: fileSize,
      })
      const uploadUrl = await getSignedUrl(s3, command, {
        expiresIn: UPLOAD_URL_TTL_SECONDS,
        signableHeaders: new Set(['content-type', 'content-length']),
      })
      const fileUrl = `https://${bucket}.s3.${region()}.amazonaws.com/${key}`

      res.set('Cache-Control', 'no-store')
      return sendSuccess(res, {
        message: 'Pre-signed upload URL generated',
        data: { uploadUrl, key, fileUrl, expiresIn: UPLOAD_URL_TTL_SECONDS },
      })
    } catch (error) {
      return next(error)
    }
  },
)

export default router
