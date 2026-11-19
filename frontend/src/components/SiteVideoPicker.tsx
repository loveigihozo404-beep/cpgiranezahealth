import { useRef, useState } from 'react'
import { ExternalLink, LoaderCircle, Upload, Video, X } from 'lucide-react'
import { uploadSiteVideo } from '../lib/apiClient'

type SiteVideoPickerProps = {
  value: string
  onChange: (url: string) => void
}

export default function SiteVideoPicker({ value, onChange }: SiteVideoPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const [previewError, setPreviewError] = useState(false)

  async function upload(file?: File) {
    if (!file) return
    setError('')
    setUploading(true)
    try {
      const result = await uploadSiteVideo(file)
      setPreviewError(false)
      onChange(result.url)
    } catch (uploadError: unknown) {
      setError(uploadError instanceof Error ? uploadError.message : 'Video upload failed.')
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <div className="admin-video-picker">
      <div className="admin-video-picker-icon"><Video size={24} aria-hidden="true" /></div>
      <div className="admin-image-picker-controls">
        <strong>Gallery video</strong>
        <small>Upload an MP4, WebM, or Ogg video · up to 100 MB</small>
        <div className="admin-image-picker-actions">
          <input
            ref={inputRef}
            type="file"
            accept="video/mp4,video/webm,video/ogg"
            disabled={uploading}
            onChange={event => upload(event.target.files?.[0])}
          />
          <button type="button" className="admin-btn admin-btn-ghost admin-btn-sm" disabled={uploading} onClick={() => inputRef.current?.click()}>
            {uploading ? <LoaderCircle size={13} className="admin-image-picker-spinner" /> : <Upload size={13} />}
            {uploading ? 'Uploading…' : 'Upload video'}
          </button>
          {value && (
            <>
              <a className="admin-btn admin-btn-ghost admin-btn-sm" href={value} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={13} /> Open video
              </a>
              <button type="button" className="admin-btn admin-btn-ghost admin-btn-sm" disabled={uploading} onClick={() => { setError(''); setPreviewError(false); onChange('') }}>
                <X size={13} /> Remove from gallery
              </button>
            </>
          )}
        </div>
        {error && <span className="admin-image-picker-error" role="alert">{error}</span>}
      </div>
      {value && (
        <div className="admin-video-preview">
          <span>Video preview</span>
          {previewError
            ? <p role="alert">This video could not be previewed here. Try opening it in a new tab.</p>
            : <video controls preload="metadata" src={value} onError={() => setPreviewError(true)} />}
        </div>
      )}
    </div>
  )
}
