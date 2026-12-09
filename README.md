# OZZI BARBER สาขา 3

ระบบจองคิวร้านตัดผม พร้อมหน้าลูกค้า ช่าง และเจ้าของร้าน ใช้ Node.js และ SQLite

| หน้า | URL ในเครื่อง |
|---|---|
| ลูกค้า | http://127.0.0.1:3033/ |
| ช่าง | http://127.0.0.1:3033/staff |
| เจ้าของร้าน | http://127.0.0.1:3033/admin |

## รันในเครื่อง

ติดตั้งแพ็กเกจก่อนด้วย `npm install` แล้วรัน `npm start` ระบบจะสร้างฐานข้อมูลไว้ที่ `data/ozzi.sqlite` และสร้างรหัสเริ่มต้นไว้ใน `data/demo-accounts.txt`

คัดลอก `.env.example` เป็น `.env` เพื่อกำหนดรหัสผ่านและค่าต่าง ๆ รหัสผ่าน `OWNER_PASSWORD`, `BARBER1_PASSWORD` และ `BARBER2_PASSWORD` จะถูกใช้เฉพาะตอนสร้างฐานข้อมูลครั้งแรก

## Deploy บน Vercel ด้วย Turso

ระบบใช้ Turso เป็น SQLite แบบถาวร เพื่อให้ข้อมูลคิว ผู้ใช้ บริการ และการตั้งค่าไม่หายเมื่อ deploy ใหม่หรือเกิด cold start ตั้ง Environment Variables ต่อไปนี้ใน Vercel แล้ว Redeploy

- `TURSO_DATABASE_URL` เช่น `libsql://your-database-name.turso.io`
- `TURSO_AUTH_TOKEN` token ของฐานข้อมูล Turso
- `OWNER_PASSWORD`, `BARBER1_PASSWORD` และ `BARBER2_PASSWORD` ใช้รหัสผ่านอย่างน้อย 8 ตัวอักษร

ถ้ารันบน Vercel โดยยังไม่ได้ตั้งค่า Turso ระบบจะหยุดพร้อมข้อความแจ้งค่า environment ที่ขาด แทนการสร้างฐานข้อมูลชั่วคราวใน `/tmp`

รูปที่อัปโหลดจากหน้าแอดมินยังไม่ถาวรบน Vercel ควรใช้ URL รูปแบบ HTTPS หรือย้ายส่วนอัปโหลดรูปไป object storage

## ทดสอบ

- `npm test` ทดสอบ API การจอง การชนกันของคิว สิทธิ์ผู้ใช้ และ Web Push
- `node test/browser.mjs` ทดสอบหน้าเว็บด้วยเบราว์เซอร์ headless
