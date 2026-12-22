import { useState } from 'react'
import { api } from '../utils/api'

export default function S3UploadDemo() {
  const [file, setFile] = useState(null)
  const [status, setStatus] = useState('')
  const [uploadedKey, setUploadedKey] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [loading, setLoading] = useState(false)

  const handleUpload = async (e) => {
    e.preventDefault()
    if (!file) return

    setLoading(true)
    setPreviewUrl('')
    setUploadedKey('')

    try {
      // STEP 1: Ask the backend (admins only) for a 60-second pre-signed upload URL. The shared api helper adds the
      // access token and CSRF header; no AWS secret ever reaches the browser.
      setStatus('1/3 Requesting temporary 60s S3 Pre-Signed Upload URL from backend...')
      const { uploadUrl, key } = await api('/uploads/presigned-url', {
        method: 'POST',
        body: { contentType: file.type, fileSize: file.size },
      })

      // STEP 2: Upload the file DIRECTLY from the browser to Amazon S3 using HTTP PUT. Type and size are part of the
      // signature, so they must match what was declared above.
      setStatus('2/3 Uploading image directly to Amazon S3...')
      const s3Res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type },
        body: file,
      })

      if (!s3Res.ok) throw new Error(`S3 upload failed with status ${s3Res.status}`)

      // STEP 3: Request a temporary 5-minute Pre-Signed View URL to display the private image
      setStatus('3/3 Fetching temporary Pre-Signed View URL to preview from private S3...')
      const { viewUrl } = await api(`/uploads/view-url?key=${encodeURIComponent(key)}`)

      setUploadedKey(key)
      setPreviewUrl(viewUrl || '')
      setStatus('Success! Image uploaded directly to S3 with zero client secrets.')
    } catch (err) {
      setStatus(`Error: ${err.message}`)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{ maxWidth: 620, margin: '48px auto', padding: 24, border: '1px solid #e5e7eb', borderRadius: 12 }}>
      <h1 style={{ fontSize: 24, fontWeight: 700, marginBottom: 8 }}>AWS S3 Pre-Signed URL Upload</h1>
      <p style={{ color: '#4b5563', marginBottom: 20 }}>
        Select a JPEG, PNG, or WebP image (max 5 MB). Your browser uploads directly to your private S3 bucket using a 60-second signed pass.
      </p>

      <form onSubmit={handleUpload} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => setFile(e.target.files?.[0] || null)}
        />

        <button
          type="submit"
          disabled={!file || loading}
          style={{
            padding: '10px 18px',
            backgroundColor: !file || loading ? '#9ca3af' : '#111827',
            color: '#fff',
            borderRadius: 8,
            border: 'none',
            cursor: !file || loading ? 'not-allowed' : 'pointer',
            fontWeight: 600,
          }}
        >
          {loading ? 'Uploading to S3...' : 'Upload Image to S3'}
        </button>
      </form>

      {status && (
        <div style={{ marginTop: 20, padding: 12, backgroundColor: '#f3f4f6', borderRadius: 8, fontSize: 14 }}>
          <strong>Status:</strong> {status}
        </div>
      )}

      {uploadedKey && (
        <div style={{ marginTop: 12, fontSize: 13, color: '#374151', wordBreak: 'break-all' }}>
          <strong>S3 Object Key:</strong> {uploadedKey}
        </div>
      )}

      {previewUrl && (
        <div style={{ marginTop: 20 }}>
          <p style={{ fontWeight: 600, marginBottom: 8 }}>Live Preview from Private S3 Bucket:</p>
          <img
            src={previewUrl}
            alt="Uploaded to S3"
            style={{ maxWidth: '100%', maxHeight: 320, borderRadius: 8, border: '1px solid #d1d5db' }}
          />
        </div>
      )}
    </div>
  )
}
