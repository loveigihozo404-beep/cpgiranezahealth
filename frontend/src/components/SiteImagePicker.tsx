import { useRef, useState } from 'react'
import { ImagePlus, LoaderCircle, Upload, X } from 'lucide-react'
import { uploadSiteImage } from '../lib/apiClient'

type SiteImagePickerProps = {
  label: string
  value: string
  onChange: (url: string) => void
}

export default function SiteImagePicker({ label, value, onChange }: SiteImagePickerProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')

  async function upload(file?: File) {
    if (!file) return
    setError('')
    setUploading(true)
    try {
      const result = await uploadSiteImage(file)
      onChange(result.url)
    } catch (uploadError: unknown) {
      setError(uploadError instanceof Error ? uploadError.message : 'Image upload failed.')
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <div className="admin-image-picker">
      <div className="admin-image-picker-preview">
        {value ? <img src={value} alt={`Preview: ${label}`} /> : <ImagePlus size={24} aria-hidden="true" />}
      </div>
      <div className="admin-image-picker-controls">
        <strong>{label}</strong>
        <small>Choose an image from your computer · JPEG, PNG, WebP or GIF · up to 8 MB</small>
        <div className="admin-image-picker-actions">
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            disabled={uploading}
            onChange={event => upload(event.target.files?.[0])}
          />
          <button type="button" className="admin-btn admin-btn-ghost admin-btn-sm" disabled={uploading} onClick={() => inputRef.current?.click()}>
            {uploading ? <LoaderCircle size={13} className="admin-image-picker-spinner" /> : <Upload size={13} />}
            {uploading ? 'Uploading…' : 'Upload image'}
          </button>
          {value && <button type="button" className="admin-btn admin-btn-ghost admin-btn-sm" disabled={uploading} onClick={() => { setError(''); onChange('') }}><X size={13} /> Remove</button>}
        </div>
        {error && <span className="admin-image-picker-error" role="alert">{error}</span>}
      </div>
    </div>
  )
}
