import { getDatabase } from './_lib/db.ts'

const registry = [
  {
    "certificate_number": "CP-ACLS-001",
    "student_name": "Jean Bosco NDAGIJIMANA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-001.pdf"
  },
  {
    "certificate_number": "CP-ACLS-002",
    "student_name": "Constance UKUNDWA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-002.pdf"
  },
  {
    "certificate_number": "CP-ACLS-003",
    "student_name": "Joy BIZIMANA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-003.pdf"
  },
  {
    "certificate_number": "CP-ACLS-004",
    "student_name": "Aimé Patient KWIZERA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-004.pdf"
  },
  {
    "certificate_number": "CP-ACLS-005",
    "student_name": "Norbert TWAGIRAYEZU",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-005.pdf"
  },
  {
    "certificate_number": "CP-ACLS-006",
    "student_name": "Japhet HARERIMANA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-006.pdf"
  },
  {
    "certificate_number": "CP-ACLS-007",
    "student_name": "Clementine UWANYIRIGIRA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-007.pdf"
  },
  {
    "certificate_number": "CP-ACLS-008",
    "student_name": "Jean Paul NDAYIZEYE",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-008.pdf"
  },
  {
    "certificate_number": "CP-ACLS-009",
    "student_name": "Blaise GAHUNGU",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-009.pdf"
  },
  {
    "certificate_number": "CP-ACLS-010",
    "student_name": "Nadine MUGISHA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-010.pdf"
  },
  {
    "certificate_number": "CP-ACLS-011",
    "student_name": "Ezechiel BIZIMANA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-011.pdf"
  },
  {
    "certificate_number": "CP-ACLS-013",
    "student_name": "Gatete Donatien",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-013.pdf"
  },
  {
    "certificate_number": "CP-ACLS-014",
    "student_name": "Simon Pierre BIRIMANA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-014.pdf"
  },
  {
    "certificate_number": "CP-ACLS-015",
    "student_name": "Gisele UMURERWA",
    "course_name": "Advanced Cardiovascular Life Support (ACLS)",
    "issue_date": "December 2026",
    "expiry_date": "December 2028",
    "status": "VALID",
    "pdf_url": "/certificates/CP-ACLS-015.pdf"
  }
] as const

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store, max-age=0')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  const code = typeof req.query?.code === 'string' ? req.query.code.trim().toUpperCase() : ''
  if (!/^CP-ACLS-\d{3}$/.test(code)) return res.status(400).json({ error: 'Invalid certificate code' })
  const item = registry.find((entry) => entry.certificate_number === code)
  if (!item) return res.status(404).json({ error: 'Certificate not found' })

  let status: string = item.status
  try {
    const database = getDatabase()
    const rows = await database.query<{ status: string }>(
      'SELECT status FROM certificates WHERE upper(certificate_number) = $1 LIMIT 1', [code],
    )
    if (rows[0]?.status) status = String(rows[0].status).toUpperCase()
  } catch {
    // The prepared public ACLS register remains readable if the app database is temporarily unavailable.
  }

  return res.status(200).json({ ...item, status: status === 'REVOKED' ? 'REVOKED' : status === 'VALID' ? 'VALID' : 'REVOKED' })
}
