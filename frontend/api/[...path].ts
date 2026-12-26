import { createApiHandler } from './_lib/app.ts'

export const config = {
  api: {
    bodyParser: false,
  },
}

export default createApiHandler()
