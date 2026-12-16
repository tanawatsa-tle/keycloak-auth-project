# ทดลองใช้ Kafka ทีละขั้น

## Kafka สำหรับทะเบียนผู้ป่วย FR-02

เมื่อสร้างผู้ป่วยใหม่ API บันทึกข้อมูลและแถวใน `emr.patient_event_outbox` ใน PostgreSQL transaction เดียวกัน Worker จากคำสั่ง `docker compose up -d --build outbox-worker` จะสร้าง topic `hospital.patient.created` ถ้าจำเป็นและส่ง `PATIENT_CREATED` โดยใช้ HN เป็น message key และ `data.patientId` เป็นข้อมูลอ้างอิงผู้ป่วย

- บัญชีฐานข้อมูลของ API ต้องมีสิทธิ์อ่านและเขียน `emr.patients` ตามการใช้งาน รวมถึง `INSERT` บน `emr.patient_event_outbox` และ `USAGE` บน sequence `emr.patient_event_outbox_sequence_seq`
- บัญชีของ worker ต้องมี `SELECT, DELETE` และ `UPDATE (sequence)` บน `emr.patient_event_outbox` เพื่ออ่าน ล็อก และลบแถวเมื่อ broker ยืนยันแล้ว รวมถึงสิทธิ์ตามหัวข้อคัดกรองด้านล่าง
- ตรวจข้อความผ่าน Kafka UI ที่ **Topics → hospital.patient.created → Messages** หลังลงทะเบียนผู้ป่วยสมมติ

## Kafka สำหรับการคัดกรองและคิวแพทย์

Backend บันทึกสถานะคิวและแถวใน `emr.opd_event_outbox` ใน transaction เดียวกัน จากนั้น worker ส่ง event เข้า topic `hospital.opd.events.v1` โดยใช้รหัสแผนกเป็น message key

| Event type | ส่งเมื่อ |
| --- | --- |
| `opd.triage.completed` | พยาบาลคัดกรองส่งผู้ป่วยเข้าคิวพยาบาลแผนก |
| `opd.doctor_queue.ready` | พยาบาลแผนกบันทึก Vital signs สำเร็จและผู้ป่วยเข้าคิวรอแพทย์ |

ข้อความมีเฉพาะ `eventId`, `type`, `departmentId` และ `occurredAt` ระบบที่ต้องการแสดงคิวล่าสุดสามารถใช้รหัสแผนกเพื่อโหลดคิวผ่าน API ตามสิทธิ์

1. ใช้บัญชี migration ที่มีสิทธิ์แก้ schema รัน `npm --prefix backend run db:migrate` ถ้าบัญชี runtime แยกจากบัญชี migration ให้สิทธิ์ `SELECT, INSERT, DELETE` และ `UPDATE (sequence)` บน `emr.opd_event_outbox` และ `USAGE` บน `emr.opd_event_outbox_sequence_seq` แก่บัญชี runtime สิทธิ์ `UPDATE (sequence)` ใช้กับการล็อกแถวของ worker
2. เปิด Kafka และ UI ด้วย `docker compose up -d --wait kafka-ui`
3. เปิด Terminal สำหรับ worker แล้วรัน `docker compose up -d --build outbox-worker` Worker อ่าน `HOSPITAL_DATABASE_URL` จาก `backend/.env` เช่นเดียวกับ API และจะสร้าง topic ให้เมื่อเริ่มทำงาน
4. ส่งคิวคัดกรองทดสอบไปยังแผนก แล้วบันทึก Vital signs จากบัญชีพยาบาลแผนก เปิด [Kafka UI](http://127.0.0.1:8081) แล้วเข้า **Topics → hospital.opd.events.v1 → Messages** เพื่อตรวจทั้งสอง event

ถ้า Kafka หรือ worker หยุด แถวที่รอส่งจะอยู่ใน PostgreSQL เมื่อ Kafka ยืนยันว่ารับข้อความแล้ว worker จะลบแถวนั้น หาก worker หยุดหลัง Kafka รับแล้วแต่ก่อน PostgreSQL ยืนยันการลบ อาจส่งซ้ำด้วย `eventId` เดิม Consumer ที่นำ event ไปแก้ข้อมูลควรใช้ ID นี้กันการทำซ้ำ

## แบบฝึกหัดแยกด้วยข้อความสมมติ

**Producer** ส่งข้อความเข้า **topic** ซึ่งเป็นช่องเก็บข้อความใน Kafka ส่วน **consumer** อ่านข้อความจาก topic เพื่อประมวลผล ตัวอย่างนี้ส่งข้อความสมมติเข้า `app.demo.v1` ผ่านสคริปต์ Node.js โดยรันได้ด้วย Docker, Node.js และ npm โดยตรง

## 1. เปิด Kafka

เปิด Docker Desktop แล้วรันจากโฟลเดอร์หลักของโปรเจกต์

```sh
docker compose up -d --wait kafka
```

คำสั่งนี้เปิด Kafka บน `127.0.0.1:9092` และรอให้ broker พร้อมรับคำขอ ตัวอย่างใช้ Kafka แบบ KRaft หนึ่งโหนดสำหรับการทดลองบนเครื่อง ใช้เฉพาะข้อความสมมติใน topic นี้

## 2. ติดตั้ง dependency และสร้าง topic

จากโฟลเดอร์หลักของโปรเจกต์ รัน

```sh
npm --prefix backend ci
npm --prefix backend run kafka:demo -- setup
```

ครั้งแรกจะเห็น `Created app.demo.v1` ถ้ารันซ้ำจะเห็น `Topic already exists: app.demo.v1`

## 3. เปิด consumer

ใน Terminal หน้าต่างแรก รันคำสั่งนี้แล้วเปิดค้างไว้

```sh
npm --prefix backend run kafka:demo -- consume
```

Consumer ใช้ group ชื่อ `app-demo` Kafka ใช้ **offset** หรือเลขตำแหน่งข้อความในแต่ละ partition เพื่อบันทึกว่า group อ่านถึงไหนแล้ว

## 4. ส่งข้อความจาก producer

เปิด Terminal หน้าต่างที่สองในโฟลเดอร์หลักของโปรเจกต์ แล้วรัน

```sh
npm --prefix backend run kafka:demo -- produce "สวัสดี Kafka"
```

หน้าต่าง producer จะแสดง `Published` พร้อม topic, partition และ offset ส่วนหน้าต่าง consumer จะแสดง offset เดียวกันพร้อมข้อมูลข้อความ ซึ่งมี `type` เป็น `demo.message` และ `text` เป็น `สวัสดี Kafka`

## 5. ลองอ่านข้อความย้อนหลัง

กด Ctrl+C เพื่อหยุด consumer แล้วเปิดใหม่ด้วย group ที่ยังไม่เคยใช้

```sh
npm --prefix backend run kafka:demo -- consume app-demo-replay
```

Group ใหม่จะอ่านข้อความที่ Kafka ยังเก็บไว้ตั้งแต่ต้น เพราะสคริปต์ตั้ง `fromBeginning: true` เมื่อใช้ชื่อ group เดิม Kafka จะเริ่มจาก offset ที่ group บันทึกไว้ล่าสุด ถ้าไม่เห็นข้อความใหม่ ลองส่งเพิ่มจากหน้าต่าง producer

## 6. ดูข้อความและ consumer group ผ่าน Kafka UI

รันจากโฟลเดอร์หลักของโปรเจกต์

```sh
docker compose up -d --wait kafka-ui
```

Compose จะเปิด Kafka ให้ด้วยถ้าบริการยังไม่ได้รัน จากนั้นเปิด [Kafka UI](http://127.0.0.1:8081) แล้วเลือก cluster `local`

- เข้า **Topics → app.demo.v1 → Messages** เพื่อดูข้อความ, partition และ offset หากยังไม่มี topic หรือข้อความ ให้ทำขั้นที่ 2 และ 4
- เข้า **Consumers** แล้วเลือก group เช่น `app-demo` เพื่อดูตำแหน่งที่บันทึกไว้และจำนวนข้อความที่ยังตามหลัง (lag)

UI เปิดให้เข้าจากเครื่องนี้และตั้งเป็นโหมดอ่านอย่างเดียว ใช้คำสั่งในขั้นก่อนหน้าเพื่อสร้าง topic หรือส่งข้อความ

## 7. หยุด Kafka และ Kafka UI

กด Ctrl+C ในหน้าต่าง consumer แล้วรัน

```sh
docker compose stop kafka-ui kafka
```

ข้อมูล topic และ offset เก็บอยู่ใน Docker volume `kafka_data` จึงอ่านต่อได้เมื่อเปิด Kafka อีกครั้ง

## ถ้าเชื่อมต่อไม่ได้

- ตรวจสถานะด้วย `docker compose ps kafka` และดู log ด้วย `docker compose logs kafka`
- ถ้า Kafka พร้อมแต่แจ้งว่าไม่มี topic ให้รันคำสั่ง `setup` ในขั้นที่ 2
- KafkaJS อาจแสดง `TimeoutNegativeWarning` บน Node.js 24 ให้ตรวจผลจากข้อความ `Published` และข้อความที่ consumer อ่านได้
- สคริปต์ใช้ `127.0.0.1:9092` โดยค่าเริ่มต้น ตั้งตัวแปร `KAFKA_BROKERS` ก่อนรันคำสั่งหากต้องการใช้ broker อื่น คั่นที่อยู่หลายรายการด้วยเครื่องหมายจุลภาค

ดูโค้ดทั้งสามคำสั่งใน [kafka-demo.js](../backend/scripts/kafka-demo.js) และอ่านเพิ่มเติมจาก [คู่มือ Apache Kafka](https://kafka.apache.org/39/getting-started/docker/) และ [KafkaJS Getting Started](https://kafka.js.org/docs/getting-started)

## คิวและการแจ้งเตือนแบบเรียลไทม์

Backend หนึ่ง instance เปิด Consumer สองกลุ่มบน `hospital.opd.events.v1` กลุ่ม `hospital-opd-queue-v1` แจ้งให้โหลดคิวผ่าน API เดิม ส่วน `hospital-opd-notification-v1` แจ้งเฉพาะผู้ป่วยเข้าคิวใหม่ โดยส่งสัญญาณผ่าน SSE ที่ `GET /api/hospital/opd/events` ตามบทบาทและแผนกของบัญชี Toast แสดงขณะเปิดเว็บ ส่วนกระดิ่งเก็บประวัติใน PostgreSQL การเชื่อมต่อใหม่จะโหลดคิวล่าสุดและตรวจสิทธิ์ใหม่ทุกนาที การกันข้อความซ้ำเก็บ 10,000 eventId ล่าสุดต่อกลุ่มในหน่วยความจำ หากขยายเป็นหลาย Backend ต้องกระจายสัญญาณไปยังทุก instance ที่มีผู้ใช้เชื่อมต่อ

ทดสอบด้วยบัญชีแยกเบราว์เซอร์ เปิดหน้าคัดกรอง หน้าพยาบาลแผนก และหน้าคิวแพทย์ ลงทะเบียนผู้ป่วยสมมติ (`opd.screening.ready`) ส่งต่อไปแผนก แล้วบันทึกสัญญาณชีพ แต่ละขั้นต้องเห็นคิวและข้อความแจ้งเตือนเฉพาะผู้รับในแผนกนั้น เมื่อกด Next queue หรือจบการตรวจ (`opd.nurse.changed` หรือ `opd.doctor.changed`) หน้าจออื่นในคิวเดียวกันต้องอัปเดตโดยไม่มีการแจ้งเตือนผู้ป่วยเข้าใหม่

Worker ใช้ HOSPITAL_DATABASE_URL จาก backend/.env โดยเปลี่ยน localhost เป็น postgres:5432 ภายใน Docker ใช้ `docker compose stop outbox-worker` เพื่อพักการส่ง และ `docker compose start outbox-worker` เพื่อส่งต่อ ตรวจด้วย `docker compose logs -f outbox-worker` หากแก้ backend/.env ให้ใช้ `docker compose up -d outbox-worker` เพื่อโหลดค่าใหม่

### ศูนย์แจ้งเตือน

หลังรัน migration ให้บัญชี Backend มีสิทธิ์ SELECT, INSERT และ UPDATE (read_at) บน emr.opd_notifications โดย migration ให้สิทธิ์นี้กับ mcp_reader หากมีบัญชีนี้ในฐานข้อมูล Consumer บันทึกข้อความเข้าใหม่แยกตามเจ้าหน้าที่ที่เปิดใช้งานในแผนกก่อนส่ง SSE และใช้คีย์ (staff_id, event_id) กันบันทึกซ้ำ กระดิ่งโหลดครั้งละ 20 รายการ สูงสุด 500 รายการล่าสุด การกดรายการจะทำเครื่องหมายว่าอ่านแล้วและเปิดคิว ส่วน Mark all as read ครอบคลุมทุกรายการในแผนกของบัญชีนั้น การปิด Toast ไม่เปลี่ยนสถานะอ่านแล้ว


## เหตุการณ์ห้องยา (FR-05)

API เขียน event ลง `orders.pharmacy_event_outbox` ใน transaction เดียวกับการสร้างใบสั่งยากลับบ้านหรือการยืนยันจ่ายยา Worker ส่ง `hospital.pharmacy.order.created` และ `hospital.pharmacy.dispensed` โดยใช้รหัสใบสั่งเป็น message key และเป็น `data.orderId` ผู้รับใช้ `eventId` ตรวจจับข้อความซ้ำได้

ถ้าบัญชี runtime แยกจากบัญชี migration ให้บัญชี API มี `SELECT, INSERT, UPDATE, DELETE` บน `orders.medications`, `INSERT` บน outbox และ `USAGE` บน sequence ของทั้งสองตาราง บัญชี worker ต้องมี `SELECT, DELETE, UPDATE (sequence)` บน outbox เพื่ออ่าน ล็อก และลบข้อความที่ส่งสำเร็จ
