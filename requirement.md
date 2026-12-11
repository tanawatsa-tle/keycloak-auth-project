# Mini Hospital Management System
## Software Requirements Specification (SRS)

**Project Name:** Mini Hospital Management System  
**Document:** requirement.md  
**Version:** 1.0.0  
**Status:** Initial Draft

---

# 1. Project Overview

## 1.1 Introduction

ระบบ Mini Hospital Management System เป็นระบบบริหารจัดการโรงพยาบาลหรือคลินิกขนาดเล็ก พัฒนาด้วยสถาปัตยกรรม Microservices เพื่อแยกการทำงานของแต่ละส่วนออกจากกัน และรองรับการขยายระบบในอนาคต

ระบบใช้ Apache Kafka เป็น Message Broker สำหรับการสื่อสารระหว่าง Backend Services แบบ Asynchronous ช่วยลดการเชื่อมต่อโดยตรงระหว่าง Service และรองรับการประมวลผล Event

## 1.2 Project Objectives

1. พัฒนาระบบบริหารจัดการข้อมูลผู้ป่วย
2. จัดการข้อมูลบุคลากรและสิทธิ์การใช้งาน
3. จัดการการนัดหมายและการเข้ารับบริการ
4. จัดการข้อมูลการตรวจรักษา
5. จัดการข้อมูลการสั่งยาและการจ่ายยา
6. จัดการข้อมูลการชำระเงิน
7. ใช้ Kafka สำหรับสื่อสารระหว่าง Backend Services
8. รองรับการขยายระบบในอนาคต

## 1.3 Technology Stack

| Technology | Purpose |
|---|---|
| React | Frontend |
| Keycloak | Authentication & Authorization |
| NestJS | Backend Services |
| PostgreSQL | Database |
| Apache Kafka | Message Broker |
| Kafka UI | Kafka Monitoring & Management |
| Docker | Containerization |
| Docker Compose | Service Orchestration |

---

# 2. System Architecture

ระบบใช้ Microservices Architecture โดยแยก Backend ตามหน้าที่ของแต่ละ Domain

## 2.1 Main Components

### Frontend
- React
- ติดต่อ Backend ผ่าน REST API
- แสดงข้อมูลผู้ป่วยและการรักษา
- จัดการข้อมูลผ่านหน้า Dashboard

### Authentication
- Keycloak
- Login / Logout
- จัดการ User และ Role
- ออก Access Token
- รองรับ Role-based Access Control (RBAC)

### Backend Services

- Patient Service: จัดการข้อมูลผู้ป่วย
- Appointment Service: จัดการนัดหมาย
- Medical Service: จัดการข้อมูลการตรวจรักษา
- Pharmacy Service: จัดการข้อมูลยา
- Billing Service: จัดการค่าใช้จ่ายและการชำระเงิน
- Notification Service: จัดการการแจ้งเตือน

### Database
- PostgreSQL
- แยกข้อมูลตาม Domain หรือ Service
- แต่ละ Service รับผิดชอบข้อมูลของตนเอง

### Message Broker
- Apache Kafka
- รับและส่ง Event ระหว่าง Services
- จัดการ Topic และ Partition
- รองรับ Producer และ Consumer

### Monitoring
- Kafka UI
- ตรวจสอบ Broker
- ตรวจสอบ Topic
- ตรวจสอบ Messages
- ตรวจสอบ Consumer Groups และ Offsets

---

# 3. User Roles

ระบบกำหนดบทบาทผู้ใช้งานเบื้องต้นดังนี้

| Role | Description |
|---|---|
| Admin | จัดการระบบและผู้ใช้งาน |
| Doctor | ตรวจรักษาและบันทึกข้อมูลการรักษา |
| Nurse | จัดการข้อมูลการรับบริการและช่วยงานตรวจรักษา |
| Receptionist | ลงทะเบียนผู้ป่วยและจัดการนัดหมาย |
| Pharmacist | จัดการยาและการจ่ายยา |
| Cashier | จัดการค่าใช้จ่ายและการชำระเงิน |

หมายเหตุ: สิทธิ์การเข้าถึงข้อมูลต้องกำหนดตามหน้าที่และขอบเขตการดูแล เช่น แผนกหรือหน่วยบริการ ไม่ควรอาศัยเพียง Role อย่างเดียว

---

# 4. Functional Requirements

## FR-01: Authentication & Authorization

ระบบต้องสามารถ:

- Login ผ่าน Keycloak
- Logout ผ่าน Keycloak
- ตรวจสอบ Access Token
- กำหนดสิทธิ์ตาม Role
- จำกัดการเข้าถึง API ตามสิทธิ์
- จัดการผู้ใช้งานและบทบาท

## FR-02: Patient Management

ระบบต้องสามารถ:

- ลงทะเบียนผู้ป่วยใหม่
- สร้าง Patient ID
- ดูข้อมูลผู้ป่วย
- แก้ไขข้อมูลผู้ป่วย
- ค้นหาผู้ป่วย
- ตรวจสอบข้อมูลผู้ป่วยซ้ำ

เมื่อสร้างผู้ป่วยใหม่ ระบบต้องส่ง Event ไปยัง Kafka

Topic: `hospital.patient.created`

## FR-03: Appointment Management

ระบบต้องสามารถ:

- สร้างนัดหมาย
- แก้ไขนัดหมาย
- ยกเลิกนัดหมาย
- ตรวจสอบตารางนัดหมาย
- ค้นหานัดหมายตามผู้ป่วยและวันที่
- เปลี่ยนสถานะนัดหมาย

Topic:
- `hospital.appointment.created`
- `hospital.appointment.updated`
- `hospital.appointment.cancelled`

## FR-04: Medical Management

ระบบต้องสามารถ:

- บันทึกข้อมูลการตรวจรักษา
- บันทึกอาการเบื้องต้น
- บันทึกผลการวินิจฉัย
- บันทึกประวัติการรักษา
- ดูประวัติการรักษาของผู้ป่วย

Topic:
- `hospital.medical.record.created`

## FR-05: Pharmacy Management

ระบบต้องสามารถ:

- เพิ่มข้อมูลยา
- แก้ไขข้อมูลยา
- ตรวจสอบจำนวนยาคงเหลือ
- บันทึกคำสั่งยา
- บันทึกการจ่ายยา
- ตัดสต็อกยาเมื่อจ่ายยาสำเร็จ

Topic:
- `hospital.pharmacy.order.created`
- `hospital.pharmacy.dispensed`

## FR-06: Billing Management

ระบบต้องสามารถ:

- สร้างรายการค่าใช้จ่าย
- คำนวณยอดชำระ
- บันทึกการชำระเงิน
- ตรวจสอบสถานะการชำระเงิน
- ดูประวัติการชำระเงิน

Topic:
- `hospital.billing.payment.completed`

## FR-07: Notification Management

ระบบต้องสามารถ:

- รับ Event จาก Kafka
- ประมวลผล Event
- ส่งการแจ้งเตือน
- บันทึกประวัติการแจ้งเตือน
- จัดการสถานะการส่งแจ้งเตือน

ตัวอย่าง Event:
- ผู้ป่วยลงทะเบียนใหม่
- มีการสร้างนัดหมาย
- มีการยกเลิกนัดหมาย
- การชำระเงินสำเร็จ

---

# 5. Kafka Requirements

## 5.1 Producer

แต่ละ Service สามารถทำหน้าที่เป็น Producer เพื่อส่ง Event ไปยัง Kafka

ตัวอย่าง:

| Producer | Event |
|---|---|
| Patient Service | PATIENT_CREATED |
| Appointment Service | APPOINTMENT_CREATED |
| Medical Service | MEDICAL_RECORD_CREATED |
| Pharmacy Service | PHARMACY_ORDER_CREATED |
| Billing Service | PAYMENT_COMPLETED |

## 5.2 Consumer

แต่ละ Service สามารถทำหน้าที่เป็น Consumer เพื่อรับ Event จาก Kafka

ตัวอย่าง:

| Consumer | รับ Event เพื่อ |
|---|---|
| Notification Service | ส่งการแจ้งเตือน |
| Analytics Service | ประมวลผลข้อมูล Dashboard |
| Pharmacy Service | รับคำสั่งยาที่เกี่ยวข้อง |
| Billing Service | รับข้อมูลรายการค่าใช้จ่ายที่เกี่ยวข้อง |

Consumer ต้องสามารถ:
- Subscribe Topic
- รับ Message
- ประมวลผล Message
- Commit Offset หลังประมวลผลสำเร็จ
- จัดการกรณีประมวลผลไม่สำเร็จ
- ป้องกันการประมวลผล Event ซ้ำ

## 5.3 Topic Naming Convention

กำหนดรูปแบบชื่อ Topic ดังนี้:

`hospital.{domain}.{event}`

ตัวอย่าง:

- `hospital.patient.created`
- `hospital.patient.updated`
- `hospital.appointment.created`
- `hospital.medical.record.created`
- `hospital.pharmacy.order.created`
- `hospital.billing.payment.completed`

## 5.4 Message Structure

Event ทุกตัวควรมีโครงสร้างมาตรฐาน

ตัวอย่าง:

```json
{
  "eventId": "uuid",
  "eventType": "PATIENT_CREATED",
  "version": 1,
  "timestamp": "2026-12-09T10:00:00Z",
  "source": "patient-service",
  "data": {
    "patientId": "P001"
  }
}
```

ไม่ควรส่งข้อมูลส่วนบุคคลหรือข้อมูลสุขภาพที่ละเอียดอ่อนเกินความจำเป็นใน Event

## 5.5 Kafka Reliability

ระบบต้องรองรับ:

- Retry เมื่อ Consumer ประมวลผลไม่สำเร็จ
- Dead Letter Queue (DLQ)
- Idempotent Consumer
- Message Key
- Consumer Group
- Offset Management
- Event Schema Versioning

---

# 6. Non-Functional Requirements

## NFR-01: Security

- ใช้ HTTPS สำหรับการสื่อสารภายนอก
- ตรวจสอบ JWT ผ่าน Keycloak
- กำหนดสิทธิ์เข้าถึง API
- กำหนด Kafka Authentication และ ACL
- จำกัดสิทธิ์การเข้าถึง Topic
- ไม่จัดเก็บ Password แบบ Plain Text
- ปกป้องข้อมูลผู้ป่วยตาม PDPA

## NFR-02: Performance

- API ต้องตอบสนองได้อย่างเหมาะสม
- รองรับการประมวลผล Event แบบ Asynchronous
- รองรับการเพิ่ม Consumer เพื่อกระจายงาน
- รองรับการเพิ่ม Partition ตามปริมาณข้อมูล

## NFR-03: Reliability

- ระบบต้องสามารถจัดการกรณี Service หยุดทำงาน
- Kafka ต้องมีการกำหนด Retention
- รองรับ Retry และ Dead Letter Queue
- มีการจัดการ Database Transaction
- ใช้ Transactional Outbox เมื่อจำเป็นเพื่อป้องกันข้อมูลใน Database กับ Event ไม่ตรงกัน

## NFR-04: Maintainability

- แยก Service ตาม Domain
- แยก Controller, Service และ Repository
- กำหนดมาตรฐาน API
- กำหนดมาตรฐาน Event
- มี Logging และ Error Handling

## NFR-05: Scalability

- รองรับการเพิ่ม Backend Service
- รองรับการเพิ่ม Kafka Broker
- รองรับการเพิ่ม Consumer Instance
- รองรับการขยาย Database

---

# 7. Data Flow

## 7.1 Patient Registration Flow

1. Receptionist Login ผ่าน Keycloak
2. React ส่งข้อมูลไป Patient Service
3. Patient Service ตรวจสอบข้อมูล
4. บันทึกข้อมูลลง PostgreSQL
5. ส่ง Event `hospital.patient.created` ผ่าน Kafka
6. Notification Service รับ Event
7. Notification Service ประมวลผลการแจ้งเตือน

## 7.2 Appointment Flow

1. Receptionist สร้างนัดหมาย
2. Appointment Service บันทึกข้อมูล
3. ส่ง Event `hospital.appointment.created`
4. Notification Service รับ Event
5. ประมวลผลการแจ้งเตือนนัดหมาย

## 7.3 Pharmacy Flow

1. Doctor บันทึกคำสั่งยา
2. Pharmacy Service รับคำสั่ง
3. ตรวจสอบข้อมูลยาและสต็อก
4. บันทึกข้อมูลลง Database
5. ส่ง Event เมื่อมีการจ่ายยาสำเร็จ
6. ระบบที่เกี่ยวข้องรับ Event ไปประมวลผล

---

# 8. Database Requirements

ระบบใช้ PostgreSQL เป็นฐานข้อมูลหลัก

ตารางเบื้องต้น:

| Table | Description |
|---|---|
| users | ข้อมูลอ้างอิงผู้ใช้งาน |
| patients | ข้อมูลผู้ป่วย |
| appointments | ข้อมูลนัดหมาย |
| medical_records | ประวัติการรักษา |
| medications | ข้อมูลยา |
| prescriptions | ข้อมูลคำสั่งยา |
| pharmacy_transactions | รายการจ่ายยา |
| bills | รายการค่าใช้จ่าย |
| payments | ข้อมูลการชำระเงิน |
| notifications | ประวัติการแจ้งเตือน |
| audit_logs | ประวัติการใช้งานระบบ |

หมายเหตุ:
- แต่ละ Service ควรเป็นเจ้าของข้อมูลของตนเอง
- ไม่ควรให้ Service อื่นเข้าถึง Database ของ Service โดยตรง
- การแลกเปลี่ยนข้อมูลระหว่าง Service ใช้ API หรือ Kafka ตามความเหมาะสม

---

# 9. System Monitoring

ระบบต้องสามารถตรวจสอบการทำงานได้

### Kafka UI

- ตรวจสอบ Kafka Broker
- ดู Topic
- ดู Message
- ดู Partition
- ดู Consumer Group
- ตรวจสอบ Consumer Lag

### Backend Logging

- บันทึก Error
- บันทึก API Request
- บันทึก Event Processing
- บันทึก Retry
- บันทึก Service Status

---

# 10. Project Scope

## Phase 1: Infrastructure

- ติดตั้ง Docker
- ติดตั้ง PostgreSQL
- ติดตั้ง Keycloak
- ติดตั้ง Kafka
- ติดตั้ง Kafka UI
- ตั้งค่า Docker Compose

## Phase 2: Authentication

- เชื่อมต่อ React กับ Keycloak
- เชื่อมต่อ NestJS กับ Keycloak
- กำหนด User Roles
- ตรวจสอบ JWT

## Phase 3: Core Services

- Patient Service
- Appointment Service
- Medical Service
- Pharmacy Service
- Billing Service

## Phase 4: Kafka Integration

- สร้าง Kafka Producer
- สร้าง Kafka Consumer
- สร้าง Topic
- จัดการ Consumer Group
- จัดการ Offset
- จัดการ Retry และ DLQ

## Phase 5: Frontend

- Login
- Dashboard
- Patient Management
- Appointment Management
- Medical Records
- Pharmacy Management
- Billing Management

## Phase 6: Testing & Deployment

- Unit Testing
- Integration Testing
- API Testing
- Kafka Event Testing
- Security Testing
- Docker Deployment

---

# 11. Out of Scope

สำหรับเวอร์ชันเริ่มต้น ยังไม่รวม:

- Laboratory Information System (LIS)
- Radiology Information System (RIS)
- Picture Archiving and Communication System (PACS)
- ระบบเชื่อมต่อโรงพยาบาลภายนอก
- ระบบประกันสุขภาพ
- ระบบ AI วิเคราะห์โรค
- ระบบ Mobile Application

สามารถเพิ่มความสามารถเหล่านี้ในอนาคตได้

---

# 12. Expected Result

เมื่อพัฒนาเสร็จสิ้น ระบบควรสามารถ:

1. Login ผ่าน Keycloak ได้
2. จัดการข้อมูลผู้ป่วยได้
3. จัดการนัดหมายได้
4. บันทึกข้อมูลการตรวจรักษาได้
5. จัดการยาและการจ่ายยาได้
6. จัดการการชำระเงินได้
7. ส่ง Event ผ่าน Kafka Producer ได้
8. รับ Event ผ่าน Kafka Consumer ได้
9. ตรวจสอบ Message ผ่าน Kafka UI ได้
10. ขยายระบบเป็น Microservices เพิ่มเติมได้

**End of Document**
