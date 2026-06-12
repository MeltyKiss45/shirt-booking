# Shirt Reservation Form

เว็บจองเสื้อแบบ deploy ได้จริง พร้อมกติกา:

- กรอกชื่อ-สกุลและรหัสนักศึกษา
- กรอกเลขรุ่นเป็นตัวเลข
- กรอกเลขที่จองเอง
- เลขเดียวกันห้ามซ้ำในรุ่นเดียวกัน
- เลขเดียวกันใช้ซ้ำข้ามรุ่นได้
- หลังบ้านล็อกอินเพื่อลบรายการทดสอบและโหลด Excel
- Excel แยกข้อมูลเป็น 1 รุ่นต่อ 1 ชีท

## Run

ดับเบิลคลิกไฟล์นี้ใน Windows แล้วปล่อยหน้าต่างดำไว้:

```text
start-booking-site.cmd
```

หรือรัน:

```bash
node server.js
```

จากนั้นเปิด `http://localhost:3000`

## Open without server

ไฟล์ HTML เดี่ยวสำหรับทดลองใช้งานอยู่ที่:

```text
outputs/shirt-booking.html
```

โหมดนี้บันทึกข้อมูลใน browser เครื่องนั้นด้วย localStorage เหมาะกับการทดลองหรือใช้เครื่องเดียว ถ้าหลายคนจองพร้อมกันให้ใช้ server/deploy

## Admin

รหัสผ่านหลังบ้านเริ่มต้น:

```text
admin123
```

ตอน deploy เปลี่ยนรหัสผ่านได้ด้วย environment variable:

```text
ADMIN_PASSWORD=your-password
```

## Deploy

ระบบนี้ใช้ Node.js และเก็บข้อมูลใน `data/bookings.json`

- Start command: `npm start` หรือ `node server.js`
- ตั้ง environment variable `PORT` ตามแพลตฟอร์มที่ใช้งาน
- ตั้ง `ADMIN_PASSWORD` เพื่อเปลี่ยนรหัสหลังบ้าน
- ถ้าต้องการเก็บข้อมูลถาวรข้ามการ deploy ใหม่ ควรต่อฐานข้อมูลจริงแทนไฟล์ JSON
