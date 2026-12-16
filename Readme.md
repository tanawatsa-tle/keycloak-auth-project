# คู่มือนักพัฒนา Keycloak Auth Project

โปรเจกต์นี้ใช้ React แสดงพอร์ทัลตาม Realm Role, NestJS บน Express ดูแลเซสชันและ API และ Keycloak จัดการการสมัคร การเข้าสู่ระบบ และบัญชีผู้ใช้ คู่มือนี้ใช้ค่าตัวอย่างของเครื่อง local ใน realm `my-hospital` และ Keycloak `26.8.2` ตาม Docker Compose

## โครงสร้างโปรเจกต์

ทดลองสร้าง topic ส่งข้อความ และอ่านกลับด้วย KafkaJS ได้ตาม [คู่มือ Kafka ทีละขั้น](docs/kafka.md)

| ตำแหน่ง | หน้าที่ |
| --- | --- |
| [frontend/src](frontend/src) | หน้าจอใน `pages/`, ส่วนใช้ซ้ำใน `components/`, การโหลดข้อมูลใน `hooks/`, API client ใน `services/` และ CSS ใน `styles/` |
| [backend/src/controllers](backend/src/controllers) | API แยกเป็น Auth, Profile, Care, Admin, HIS และ Hospital |
| [backend/src/controllers/hospital](backend/src/controllers/hospital) | แยกตามงานของผู้ใช้ ได้แก่ ผู้ป่วย คิวคัดกรองพยาบาล งานตรวจแพทย์ ทะเบียน OPD หอผู้ป่วย เภสัชกร และ Admin/HR |
| [backend/src/repositories](backend/src/repositories) | เชื่อม PostgreSQL และจัดการ query กับ transaction ที่ใช้ร่วมกัน |
| [backend/src/services](backend/src/services) | จัดการ audit และบันทึกการเปิดดูผู้ป่วย |
| [backend/prisma/migrations](backend/prisma/migrations) | migrations ของ PostgreSQL |
| [database](database) | SQL schema เดิมใน `hospital.sql`, ข้อมูลตัวอย่างใน `seeds/` และเครื่องมือ local ใน `scripts/` |

เส้นทาง Hospital ใช้คำนำหน้า `/api/hospital` ตามเดิม หน้า Consult ส่งบันทึก SOAP ไปที่ `POST /api/hospital/opd/consultation/:visitId` และแสดงบันทึกล่าสุดของผู้ตรวจใน visit นั้น

## Architecture

```mermaid
flowchart LR
    Web["React / Vite<br/>localhost:5173"]
    API["NestJS / Express<br/>localhost:3001"]
    Store["Express session<br/>MemoryStore"]
    KC["Keycloak<br/>localhost:8080"]
    Google["Google Identity Provider"]
    Microsoft["Microsoft Entra ID"]
    Data["Keycloak Docker volume"]
    PG["PostgreSQL<br/>Hospital data + outbox"]
    Worker["Kafka outbox worker"]
    Kafka["Apache Kafka"]
    KafkaUI["Kafka UI"]

    Web -->|"JSON API + session cookie"| API
    API -->|"Read and write session"| Store
    API -->|"SQL via pg"| PG
    Worker -->|"Read and acknowledge outbox"| PG
    Worker -->|"PATIENT_CREATED"| Kafka
    KafkaUI -->|"Inspect topics and messages"| Kafka
    API -->|"OIDC discovery and code exchange"| KC
    API -->|"Service account token and Admin REST API"| KC
    Web -.->|"Browser redirects for login, registration and logout"| KC
    KC <-->|"Google OAuth"| Google
    KC <-->|"Microsoft OAuth"| Microsoft
    KC -->|"Persist realm and user data"| Data
```

| ส่วน                                                                               | หน้าที่                                                                              |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [backend/src/server.js](backend/src/server.js) | เริ่ม NestJS, เชื่อม Keycloak และประกอบ controllers |
| [Dashboards.jsx](frontend/src/pages/Dashboards.jsx) | แสดงหน้า Patient, หน้าร่วม Doctor และ Nurse และหน้า Admin |
| [AdminUsers.jsx](frontend/src/pages/AdminUsers.jsx) | ค้นหาและแบ่งหน้ารายชื่อผู้ใช้ พร้อมหน้าต่างแก้บัญชีสำหรับแอดมิน |
| [keycloak.js](frontend/src/services/keycloak.js) | เริ่ม Login และ Logout ผ่าน backend และส่ง session cookie ไปกับ API requests |
| [ธีม app-registration](keycloak/themes/app-registration/login/theme.properties) | สืบทอด UI ของ `keycloak.v2` พร้อมลิงก์ Register และปุ่มสมัครด้วย Google หรือ Microsoft |
| [docker-compose.yml](docker-compose.yml) | รัน Keycloak, mount ธีม และเก็บข้อมูล Keycloak ใน named volume |

เบราว์เซอร์ใช้คุกกี้ `keycloak.sid` แบบ HttpOnly เพื่ออ้างถึงเซสชันใน backend เซสชันเก็บข้อมูลผู้ใช้, ID token สำหรับ Logout และ Access token สำหรับ API ตรวจสอบเซสชัน แอปใช้ MemoryStore ตามค่าเริ่มต้นของ `express-session` การรีสตาร์ต backend จึงล้างเซสชันของแอป ส่วนข้อมูลบัญชีที่บันทึกใน Keycloak อยู่ใน Docker volume

### เส้นทาง Login, Register และ Logout

```mermaid
flowchart TD
    Portal["React เรียก GET /api/me"]
    Portal -->|"200"| Profile["เปิดหน้า Patient, Clinical workspace หรือ Admin ตาม Realm Role"]
    Portal -->|"401"| Login["/auth/login เปิดหน้า Login ของ Keycloak"]
    Login -->|"รหัสผ่านหรือ Sign in with Google"| Callback["/auth/callback"]
    Login -->|"Sign in with Microsoft"| MicrosoftLogin["/auth/login/microsoft เปิดหน้าเลือกบัญชี"]
    MicrosoftLogin --> Callback
    Login -->|"Register"| Register["/auth/register เปิดหน้า Register"]
    Register -->|"ส่งฟอร์มสมัคร"| Callback
    Register -->|"Sign up with Google"| Google["/auth/register/google เปิด Google"]
    Google --> Callback
    Register -->|"Sign up with Microsoft"| MicrosoftRegister["/auth/register/microsoft เปิดหน้าเลือกบัญชี"]
    MicrosoftRegister --> Callback
    Callback --> Verify["แลก authorization code และตรวจ state, nonce, PKCE"]
    Verify --> Pending{"บัญชีทั่วไปยังไม่มีข้อมูลสมัครเพิ่มเติม?"}
    Pending -->|"ใช่"| Complete["/register/complete กรอกเบอร์มือถือและวันเกิด"]
    Complete --> End
    Pending -->|"ไม่ใช่"| Intent{"registering เป็น true?"}
    Intent -->|"ใช่"| End["จบเซสชัน Keycloak ที่เกิดจากการสมัคร"]
    Intent -->|"ไม่ใช่"| Save["สร้างเซสชันแอปแล้ว redirect ไป /"]
    Save --> Portal
    Profile -->|"Logout"| Logout["/auth/logout ล้างเซสชันแอปและจบเซสชัน Keycloak"]
    End --> Return["/auth/logout/callback"]
    Logout --> Return
    Return --> Login
```

- **Role ที่แสดง** มาจาก Realm Roles ใน Access Token ที่ผ่านการตรวจแล้ว Backend ตรวจลายเซ็น RS256 ด้วย JWKS ของ Keycloak ตรวจ issuer, client, subject และเวลาหมดอายุ ส่วน `userForResponse()` กรอง Role ระบบหกตัวก่อนส่งให้ frontend
- **สิทธิ์ Admin** มาจาก Realm Role ชื่อ `admin` ใน `realm_access.roles` ตอนล็อกอิน Backend เก็บผลเป็น `isAdmin` และใช้ `requireAdmin` ตรวจทุก API จัดการผู้ใช้ การเปลี่ยน Role มีผลต่อเซสชันใหม่เมื่อเข้าสู่ระบบอีกครั้ง
- **Service account** เป็นตัวตนที่ backend ใช้เรียก Admin REST API สิทธิ์ `realm-management/manage-users` อยู่บน service account ของ client สำหรับจัดการผู้ใช้ แอปเลือกบัญชีของเจ้าของโปรไฟล์จาก `session.user.id`

### API ของแอป

| Method และ path                | สิทธิ์             | ผลลัพธ์                                                                       |
| ------------------------------ | ------------------ | ----------------------------------------------------------------------------- |
| `GET /health`                  | ทุกคน              | ตรวจว่า Express พร้อมรับคำขอ                                                  |
| `GET /api/me` | มีเซสชันแอป        | โปรไฟล์, Role และ `dashboardRole`                                       |
| `GET /api/me/access-token`     | มีเซสชันแอป        | Access token ของตัวเองและ decoded JWT payload พร้อม `Cache-Control: no-store` |
| `PUT /api/me/profile`          | มีเซสชันแอป        | บันทึก Username, First name และ Last name ของผู้ใช้ปัจจุบันลง Keycloak        |
| `GET /api/care` | Realm Role `patient`, `doctor` หรือ `nurse` | วอร์ดและทีมดูแลของผู้ป่วย หรือรายชื่อผู้ป่วยตามสิทธิ์ของบุคลากร |
| `GET /api/admin/summary` | Realm Role `admin` | จำนวนบัญชี แพทย์ ผู้ป่วย และวอร์ด |
| `POST /api/care/patients/:id/view` | Realm Role `doctor` หรือ `nurse` | เปิดโปรไฟล์ผู้ป่วยตามขอบเขตที่ได้รับมอบหมายและบันทึกการเข้าดู |
| `POST /api/admin/users/:id/roles` | Realm Role `admin` | เพิ่ม Realm Role `patient`, `doctor`, `nurse` หรือ `admin` ให้ผู้ใช้ |
| `GET /api/admin/audit?first=0&filter=all&search=` | Realm Role `admin` | Search and filter retained audit events, 20 per page |
| `GET /api/admin/users?first=0&search=` | Realm Role `admin` | ค้นหาจาก username ชื่อ นามสกุล หรืออีเมล และแบ่งหน้าละ 20 รายการ |
| `POST /api/admin/users`        | Realm Role `admin` | สร้างบัญชีด้วยรหัสผ่านชั่วคราวที่ต้องเปลี่ยนเมื่อเข้าสู่ระบบ                  |
| `PUT /api/admin/users/:id/profile` | Realm Role `admin` | แก้ username ชื่อ นามสกุล และอีเมล |
| `PUT /api/admin/users/:id/department` | Realm Role `admin` | เปลี่ยนแผนกของบัญชีที่ผูกกับทะเบียนบุคลากร |
| `PUT /api/admin/users/:id/password` | Realm Role `admin` | ตั้งรหัสผ่านชั่วคราว |
| `PUT /api/admin/users/:id/status` | Realm Role `admin` | ระงับหรือเปิดใช้งานบัญชี |
| `DELETE /api/admin/users/:id` | Realm Role `admin` | ลบบัญชีที่ยังไม่ผูกกับทะเบียนบุคลากรหรือผู้ป่วย โดยแอดมินลบบัญชีตนเองไม่ได้ |
| `POST /api/hospital/patients` | เจ้าหน้าที่ทะเบียนในแผนก | ลงทะเบียน สร้าง HN และบันทึก outbox |
| `POST /api/hospital/patients/search` | เจ้าหน้าที่ทะเบียนในแผนก | ค้นหา HN เลขบัตรประชาชน หรือชื่อ |
| `GET /api/hospital/patients/:id` | เจ้าหน้าที่ทะเบียนในแผนก | ดูรายละเอียดผู้ป่วย |
| `PUT /api/hospital/patients/:id` | เจ้าหน้าที่ทะเบียนในแผนก | แก้ไขข้อมูลผู้ป่วยและตรวจข้อมูลซ้ำ |
| `GET /api/hospital/access` | มีเซสชันแอป | คืนหน้าที่เข้าได้ ประเภทบุคลากร และชื่อแผนก |
| `GET /api/hospital/triage` | พยาบาล | ดูจำนวนคนรอ เคสที่ตนรับอยู่ และรายการแผนก |
| `POST /api/hospital/triage/next` | พยาบาล | เรียกผู้ป่วยรายถัดไปเมื่อพยาบาลยังไม่มีเคสคัดกรอง |
| `POST /api/hospital/triage/:visitId/send` | พยาบาลคัดกรองเจ้าของเคส | บันทึก Subject และส่งเข้าคิวพยาบาลแผนก |
| `POST /api/hospital/triage/:visitId/vitals` | พยาบาลแผนกเจ้าของเคส | บันทึก Vital signs และส่งเข้าคิวแพทย์ |
| `POST /api/hospital/opd/consultation/queue/next` | แพทย์ | เรียกคนถัดไปเมื่อแผนกยังไม่มีเคสกำลังตรวจ |
| `GET /api/hospital/history/:patientId` | แพทย์หรือพยาบาล | ดูประวัติการตรวจ Completed ตามขอบเขตสิทธิ์ |

## เริ่มระบบ local

ใช้ Docker Compose และ Node.js รุ่นที่ Vite รองรับ เช่น Node.js 24 จาก root ของ repo ให้เปิด PostgreSQL, Keycloak, Kafka และ Kafka UI

```sh
docker compose up -d --wait postgres keycloak kafka kafka-ui
```

เปิด Keycloak Admin Console ที่ `http://localhost:8080/admin/` แล้วเลือก realm `my-hospital` หากเป็น Docker volume ใหม่ ให้สร้าง realm และ client ตามหัวข้อถัดไป ตั้งค่า `backend/.env` ด้วยค่า secret จากเครื่องของตัวเอง

```dotenv
KEYCLOAK_ISSUER=http://localhost:8080/realms/my-hospital
KEYCLOAK_CLIENT_ID=web-app
KEYCLOAK_CLIENT_SECRET=<login-client-secret>
SESSION_SECRET=<random-session-secret>
BACKEND_URL=http://localhost:3001
FRONTEND_URL=http://localhost:5173
KEYCLOAK_PROFILE_CLIENT_ID=profile-service
KEYCLOAK_PROFILE_CLIENT_SECRET=<profile-client-secret>
HOSPITAL_DATABASE_URL=postgresql://admin:admin123@127.0.0.1:5434/my_database
KAFKA_BROKERS=127.0.0.1:9092
```

สองค่า `KEYCLOAK_PROFILE_CLIENT_*` จำเป็นเมื่อใช้การบันทึกโปรไฟล์และจัดการบัญชี เก็บ secret ใน `backend/.env` ซึ่ง Git ignore อยู่แล้ว คำสั่งด้านล่างใช้กับฐานใหม่หรือฐานที่ตั้ง Prisma baseline แล้ว หากฐานเดิมสร้างตารางด้วย SQL ให้ทำตามหัวข้อ Prisma migrations ก่อน รัน backend และ frontend คนละ terminal โดยเริ่มจาก root ของ repo ในแต่ละหน้าต่าง

```sh
cd backend
npm ci
npm run db:migrate
npm run dev
```

หลังตั้งค่า backend/.env และ migrate แล้ว เปิด Worker จาก root ครั้งแรกดังนี้ ครั้งต่อไป docker compose up -d จะเปิด Worker ด้วย ส่วน Consumer ทั้งสองเริ่มพร้อม Backend

```sh
docker compose up -d --build outbox-worker
```

```sh
cd frontend
npm ci
npm run dev
```

เปิด `http://localhost:5173` สำหรับหน้าแอป และใช้ `http://localhost:3001/health` ตรวจ backend ถ้าเปลี่ยน host หรือ port ให้ปรับค่าใน `.env` และ URL ฝั่ง frontend ใน [keycloak.js](frontend/src/services/keycloak.js) ให้ตรงกัน ตั้ง `APP_REGISTRATION_URL` ให้ชี้ไปที่ `<BACKEND_URL>/auth/register` หากใช้ backend คนละ URL กับค่าเริ่มต้นของ Compose

## NestJS และ Swagger

Backend ใช้ NestJS บน Express adapter เพื่อรองรับ session cookie และการตอบกลับเดิมของ Keycloak เปิด [Swagger UI](http://localhost:3001/docs) หรือ [OpenAPI JSON](http://localhost:3001/docs-json) หลังรัน backend

สำหรับ API ที่ใช้ session ให้เข้าสู่ระบบผ่านหน้าแอป แล้วเปิด Swagger บน hostname เดียวกับที่ใช้ Login เพื่อให้เบราว์เซอร์ส่งคุกกี้ `keycloak.sid` ส่วน HIS API ใช้ปุ่ม **Authorize** เพื่อใส่ Keycloak access token แบบ Bearer

## การป้องกันข้อมูลทะเบียน

- เก็บเลขบัตร เบอร์ผู้ป่วย เลขหนังสือเดินทาง และเบอร์บุคลากรด้วย AES-256-GCM ผูก ciphertext กับรหัสเจ้าของและชื่อฟิลด์ ค้นหาเลขบัตรด้วย HMAC-SHA-256 แยกกุญแจจาก AES ชื่อ วันเกิด และเวชระเบียนยังไม่ได้เข้ารหัสระดับฟิลด์
- หยุดการเขียนระหว่างย้าย ใช้บัญชีเจ้าของ schema รัน `npm run db:migrate` ใน backend แล้วรัน `npm run db:protect` ก่อนเปิด API การย้ายล็อกตาราง ตรวจการถอดกลับ และล้างช่อง plaintext ใน transaction เดียว ประวัติสำรองและ WAL เดิมอาจยังมีค่าเก่า
- Backend อ่านกุญแจจาก `PATIENT_AES_KEY` และ `PATIENT_HMAC_KEY` ใน environment เท่านั้น เครื่องพัฒนาเก็บใน `backend/.env` ที่ Git ข้ามอยู่แล้ว สำหรับฐานใหม่ให้ใช้ค่าสุ่มอิสระอย่างละ 32 ไบต์ในรูปแบบ Base64 ใช้กุญแจคนละชุดสำหรับแต่ละฐาน
- Production ให้จ่ายตัวแปรทั้งคู่ผ่าน Secret Manager เมื่อต้องหมุนกุญแจ ให้หยุด API สำรองข้อมูลและกุญแจเดิม ตั้ง `NEXT_PATIENT_AES_KEY` และ `NEXT_PATIENT_HMAC_KEY` ตอนรัน `db:protect` จากนั้นสลับตัวแปรหลักไปยังชุดใหม่และตรวจซ้ำก่อนเปิด API
- ต้องให้บัญชี API อ่าน emr.privacy_key และ INSERT ใน emr.registry_audit พร้อม USAGE บน sequence โดย migration ให้สิทธิ์นี้กับ mcp_reader ถ้ามีอยู่ การอ่านทะเบียนปิดบังเลขบัตรและเบอร์โทร ผู้มี ROLE_REGISTRAR เปิดค่าเต็มผ่าน POST /api/hospital/patients/:id/reveal ได้ หน้าเว็บซ่อนกลับใน 30 วินาที การบันทึกที่ละฟิลด์ไว้จะเก็บค่าเดิม ส่วนค่าว่างลบค่าเดิม
- สำหรับ HTTPS ตั้ง BACKEND_URL, FRONTEND_URL และ KEYCLOAK_ISSUER เป็น https พร้อม TLS_KEY_FILE และ TLS_CERT_FILE ที่ API ตั้ง VITE_BACKEND_URL ตอน build หากเว็บแยก origin และปรับ callback ใน Keycloak ให้ตรงกัน โหมด production บังคับ HTTPS ส่วนค่าเริ่มต้น local ยังใช้ HTTP
- เติมเฉพาะช่องว่างในฐานจำลองที่ผ่าน db:protect ด้วย `node scripts/mock-contacts.js --local-missing-only` จาก backend ใช้เฉพาะเครื่องพัฒนาเท่านั้น ไม่มีการส่งข้อความออก

## Synthetic seed

ใช้ข้อมูลสมมติจาก [Prisma Seed](backend/prisma/seed.js) สำหรับฐานแยกในเครื่องเท่านั้น ห้ามใช้สำเนาฐานจริงหรือรัน `database/scripts/reset-local.mjs` เพื่อเตรียม Seed นี้

| NODE_ENV และ SEED_ENV | ฐาน PostgreSQL | ผู้ป่วย | ทีมแพทย์และพยาบาล |
|---|---|---:|---:|
| development | hospital_seed_development | 12 | 2 |
| test | hospital_seed_test | 4 | 1 |
| demo | hospital_seed_demo | 24 | 3 |

สร้างฐานเปล่าเฉพาะครั้งแรกจาก root ของโปรเจกต์ หากมีฐานทดสอบนี้แล้วให้ข้ามคำสั่ง createdb

```sh
docker compose up -d --wait postgres
docker compose exec -T postgres createdb -U admin hospital_seed_test
cd backend
npm ci
```

ตั้ง `SEED_DATABASE_URL` ใน shell ด้วย URL ของบัญชี local ที่มีสิทธิ์สร้าง schema เช่น `postgresql://USER:PASSWORD@127.0.0.1:5434/hospital_seed_test` ผ่านตัวจัดการ Secret ห้ามเก็บรหัสจริงใน Git หรือใส่ในคำสั่งที่ถูกบันทึกใน history ใช้เฉพาะ localhost, 127.0.0.1 หรือ [::1] โดยไม่มี query string และตรวจชื่อฐานก่อน migrate

```sh
(
  export NODE_ENV=test SEED_ENV=test SEED_CONFIRM=synthetic-only
  HOSPITAL_DATABASE_URL="${SEED_DATABASE_URL:?Set SEED_DATABASE_URL first}" npm run db:migrate
  npm run db:seed
  SEED_INTEGRATION=1 node --test seed-integration.test.js
)
```

- Seed ใช้เฉพาะ `SEED_DATABASE_URL` ไม่มี fallback ไปฐานหลัก ตั้ง `SEED_PATIENTS` 1–500 และ `SEED_TEAMS` 1–20 ได้ก่อนรัน ค่าเริ่มต้นต่างกันตามตาราง แต่ละทีมมีแพทย์ พยาบาล วอร์ด ห้อง และเตียง มีพยาบาลคัดกรอง เจ้าหน้าที่ทะเบียนและเภสัชกรร่วมกัน
- ผู้ป่วยแต่ละรายมีประวัติการตรวจ สัญญาณชีพ คำสั่งยาจำลอง และคิว OPD อีกหนึ่งรายการ สลับขั้นคัดกรอง วัดสัญญาณชีพ และรอแพทย์ ไม่สร้างเลขบัตรหรือเบอร์โทรจริง ไม่มีการส่ง SMS, Email, Kafka หรือเขียน Outbox
- ระบบล็อกการ Seed ต่อฐานและเขียน SQL ใน transaction เดียว การรันซ้ำค่าเดิมคง ID และสถานะคิว ไม่ล้างตาราง การลดจำนวนไม่ลบข้อมูลเดิม ใช้ฐานว่างเมื่อเปลี่ยนโครงสร้างทีม การทดสอบ integration ใช้เฉพาะฐาน test ที่ยังไม่ได้แก้ข้อมูลผ่านแอป
- `backend/prisma/generated/hospital-seed-<profile>.json` เป็นไฟล์ realm จำลองสำหรับ Keycloak ที่แยกจากระบบหลัก UUID ตรงกับข้อมูลในฐาน ใช้โดเมน example.test ไม่มีรหัสผ่าน ปิด realm และผู้ใช้ไว้ ไม่มีการ import อัตโนมัติ การรัน Seed ไม่เพิ่มบัญชีใน realm ที่กำลังใช้งาน
- [Masking utility](backend/src/services/masking.js) รองรับเลขบัตร 13 หลัก เบอร์โทร 10 หลัก และอีเมล คืน null เมื่อรูปแบบไม่ถูกต้อง การปิดบังบางส่วนไม่รับประกันว่าข้อมูลจะระบุตัวบุคคลไม่ได้

## Prisma migrations สำหรับ PostgreSQL

ตั้ง `HOSPITAL_DATABASE_URL` ใน `backend/.env` ให้ชี้ไปยัง PostgreSQL ของโรงพยาบาล Prisma จัดการ schema ทั้งห้า ส่วน backend ใช้คำสั่ง SQL และ transaction ผ่าน `pg` ตามเดิม

- **ฐานใหม่ที่ยังไม่มีตารางโรงพยาบาล** ใช้ `npm run db:migrate` จาก `backend` ด้วยบัญชีที่มีสิทธิ์สร้าง schema และตาราง
- **ฐานเดิมที่สร้างด้วย `database/hospital.sql`** ตรวจว่าโครงสร้างตรงกับ migration `0_hospital_baseline` ก่อน โดยคอลัมน์ `emr.patients.is_active` จะมีอยู่แล้วก็ได้ จากนั้นใช้ `npm run db:baseline` ครั้งแรกเพื่อบันทึก baseline แล้วรัน `npm run db:migrate` เพื่อใช้ migrations ที่ยังค้าง รวมถึงสถานะบัญชีผู้ป่วย คิวพยาบาล และทะเบียนผู้ป่วยพร้อม Kafka outbox
- ตรวจสถานะด้วย `npm run db:status` เมื่อต้องการพัฒนา migration ใหม่ ให้แก้ `backend/prisma/schema.prisma` แล้วใช้ `npm run db:migrate:dev -- --name ชื่อการเปลี่ยนแปลง` บนฐานพัฒนา Prisma ใช้ shadow database สำหรับขั้นตอนนี้

หากบัญชีที่ backend ใช้มีสิทธิ์จำกัด ให้กำหนด `HOSPITAL_DATABASE_URL` ของบัญชีที่มีสิทธิ์ DDL ใน shell ที่ใช้รัน migration โดยเฉพาะ

## PostgreSQL MCP สำหรับ Codex

MCP ใช้ stdio และเชื่อม PostgreSQL ใน Docker ผ่าน `127.0.0.1:5434` ด้วยบัญชี `mcp_reader` ที่อ่านและเขียนข้อมูลตามสิทธิ์ที่ได้รับ ใช้ Node.js 24 แล้วรันจาก root ของ repo

```sh
docker compose up -d postgres
npm --prefix postgres-mcp ci
sh postgres-mcp/setup.sh
```

สคริปต์ตั้งค่าบัญชีในฐานข้อมูลเดิมได้และเก็บรหัสผ่านที่สร้างไว้ใน `postgres-mcp/.env` ซึ่ง Git ignore ไว้แล้ว เพิ่ม MCP ใน Codex ด้วยคำสั่งนี้จาก root ของ repo

```sh
codex mcp add postgres-local -- "$(command -v node)" "--env-file=$PWD/postgres-mcp/.env" "$PWD/postgres-mcp/server.mjs"
```

เปิดแชตใหม่แล้วเรียก `postgres_status` เพื่อตรวจการเชื่อมต่อ ชุดเครื่องมือมี `list_tables` สำหรับดูตารางที่เข้าถึงได้, `describe_table` สำหรับดูคอลัมน์ และ `read_table` สำหรับอ่านตัวอย่างสูงสุด 100 แถวต่อครั้ง

ใช้ `insert_row` เพิ่มข้อมูล และ `update_row` แก้ไขทีละแถวด้วย primary key แบบคอลัมน์เดียว

สคริปต์ให้สิทธิ์ `SELECT`, `INSERT` และ `UPDATE` กับตารางที่มีอยู่ใน `emr`, `facility`, `hr`, `master` และ `orders` ระบุชื่อ schema เมื่อเรียกเครื่องมือกับตารางในกลุ่มนี้ และรันสคริปต์อีกครั้งเมื่อเพิ่มตารางในกลุ่มนี้

หากต้องการเปิดให้อ่านและเขียนตารางใน `public` ให้เข้า `psql` ด้วย `docker compose exec postgres psql -U admin -d my_database` แล้วรันคำสั่งด้านล่างโดยเปลี่ยน `my_table` เป็นชื่อตารางที่ต้องการเปิด

```sql
GRANT SELECT, INSERT, UPDATE ON TABLE public.my_table TO mcp_reader;
```

หากคอลัมน์ใช้ `serial` ให้เพิ่มสิทธิ์ `USAGE` บน sequence ที่เป็นค่าเริ่มต้นของคอลัมน์นั้นด้วย

## เพิ่ม Client ใหม่ใน Keycloak

### Client สำหรับ Login และ Register

1. เลือก realm ของแอป แล้วเข้า **Clients → Create client** เลือก **OpenID Connect** ตั้ง Client ID เช่น `web-app`
2. เปิด **Client authentication** และ **Standard flow** แล้วบันทึก แอปใช้ authorization code flow และส่ง PKCE แบบ `S256`
3. ใน **Settings** เพิ่ม **Valid redirect URIs** เป็น `http://localhost:3001/auth/callback` และ **Valid post logout redirect URIs** เป็น `http://localhost:3001/auth/logout/callback` ใช้ URL จริงของ backend ในแต่ละ environment
4. เปิด Client scope `roles` เป็น Default เพื่อให้ Access Token ส่ง `realm_access.roles` และใช้ Access Token แบบ JWT ลงลายเซ็น RS256 ตรวจว่า client ใช้ scopes `profile` และ `email` สำหรับข้อมูลโปรไฟล์ ใน **Login settings → Login theme** เลือก `app-registration`
5. หากต้องการสมัครด้วยฟอร์ม เปิด **Realm settings → Login → User registration** จากนั้นคัดลอก Client ID กับ Secret จาก **Credentials** ลง `KEYCLOAK_CLIENT_ID` และ `KEYCLOAK_CLIENT_SECRET` แล้วรีสตาร์ต backend

Backend อ่าน client สำหรับ Login ได้หนึ่งตัวต่อ process จาก environment ถ้าสร้าง client สำหรับอีกแอป ให้แอปนั้นใช้ config ของตัวเอง [คู่มือ OIDC clients ของ Keycloak](https://www.keycloak.org/docs/latest/server_admin/index.html#_oidc_clients)

### Client สำหรับบันทึกโปรไฟล์และจัดการบัญชี

1. สร้าง OpenID Connect client อีกตัว เช่น `profile-service` ใน realm เดียวกัน เปิด **Client authentication** และ **Service accounts roles** ปิด **Standard flow** สำหรับ client ที่ใช้เฉพาะ backend
2. เข้า **Service account roles → Assign role → Filter by clients** แล้วเลือก `manage-users` จาก `realm-management` หากคอลัมน์ **Inherited** แสดง `false` หมายถึง role ถูก assign โดยตรง
3. ใน **Client scopes → dedicated scope → Scope** ตรวจว่า role scope mappings อนุญาต `realm-management/manage-users` โดยเฉพาะเมื่อ **Full Scope Allowed** ปิดอยู่
4. เข้า **Client scopes → Add client scope** แล้วเพิ่ม `kc-admin-api` เป็น **Default** โค้ดเรียก client credentials grant โดยอาศัย default scopes ที่ผูกกับ client
5. คัดลอก Client ID กับ Secret ไปที่ `KEYCLOAK_PROFILE_CLIENT_ID` และ `KEYCLOAK_PROFILE_CLIENT_SECRET` แล้วรีสตาร์ต backend

### ตั้งค่าพอร์ทัลโรงพยาบาล

หน้าที่อ่านข้อมูลโรงพยาบาลใช้ `HOSPITAL_DATABASE_URL` ใน `backend/.env` ให้ใช้บัญชี PostgreSQL ที่มีสิทธิ์ `SELECT` บน schema `hr`, `facility`, `emr`, `orders` และ `master` ตัวอย่างรูปแบบ URL คือ `postgresql://USER:PASSWORD@127.0.0.1:5434/my_database` แล้วรีสตาร์ต backend หลังตั้งค่า

| หน้า | ข้อมูลและขอบเขต |
| --- | --- |
| `/patients` | เจ้าหน้าที่ทะเบียนลงทะเบียน ค้นหา ดู และแก้ไขข้อมูลผู้ป่วยข้ามแผนก |
| `/opd-registration` | เจ้าหน้าที่ทะเบียนค้นหาคิว OPD ทุกแผนก ส่วนพยาบาลค้นคิวแผนกตนเองได้ด้วย HN เลขบัตรประชาชน หรือชื่อ |
| `/nurse-triage` | พยาบาลคัดกรอง OPD กรอก Subject แล้วส่งเข้าคิวแผนก พยาบาลแผนกเรียกคิวของตน บันทึก Vital signs และส่งให้แพทย์ |
| `/doctor-queue` | ดูคิว OPD ของแผนกและเรียกคนถัดไป แพทย์แต่ละคนตรวจพร้อมกันได้คนละหนึ่งเคส |
| `/doctor-consultation` | เปิดเคสที่แพทย์ผู้ล็อกอินกำลังตรวจโดยอัตโนมัติ บันทึก SOAP หรือสั่งยา |
| `/patient-care-history` | แพทย์และพยาบาลดูเฉพาะการตรวจ Completed ตามขอบเขตสิทธิ์ |
| `/pharmacy/dispense` | เภสัชกรตรวจคิวและยืนยันจ่ายยากลับบ้านทั้งใบสั่ง |
| `/pharmacy/history` | เภสัชกรดูประวัติยา ผู้จ่าย และเวลาจ่าย |
| `/pharmacy/inventory` | เภสัชกรเพิ่มยา แก้ชื่อยา ดูหรือปรับยอดคงเหลือ และลบยาที่ไม่มีใบสั่งอ้างอิง |
| `/admin/settings` | ผู้ดูแลและ HR ดูทะเบียนบุคลากร วอร์ด ห้อง และรายการบริการ ผู้ดูแลจัดการบัญชีได้ที่ `/admin/overview` |
| `/my-health` | ผู้ป่วยดู HN ประวัติการตรวจ ผลวินิจฉัย และยาที่จ่ายแล้วของตนเอง |

หลังรัน migration ของ FR-05 ให้เภสัชกรเพิ่มชื่อยา (รวมความแรงและรูปแบบยา) หน่วยนับ และยอดคงเหลือในทะเบียนก่อนเริ่มจ่ายยา แพทย์เลือกยากลับบ้านจากทะเบียน ส่วนใบสั่งเดิมจะจับคู่กับชื่อเต็มโดยไม่แยกตัวพิมพ์ หากไม่มีชื่อที่ตรงกันหรือสต็อกไม่พอ ระบบจะพักใบสั่งไว้ในคิว การยืนยันสำเร็จจะบันทึกการจ่ายและตัดสต็อกทั้งใบสั่งใน transaction เดียวกัน

Login และ Refresh session ติดต่อ Keycloak เพื่อรับ token ส่วนหน้าข้อมูลโรงพยาบาลอ่าน PostgreSQL โดยใช้ `staff_id` หรือ `patient_id` จาก claims และตรวจว่าแถวข้อมูลผูกกับ `sub` เดียวกัน ให้ตั้ง protocol mapper ของ Login client สำหรับทั้งสอง claim และจำกัดสิทธิ์แก้ attribute ให้แอดมิน

1. สร้าง Realm Roles ชื่อ `patient`, `doctor`, `nurse` และ `admin` แล้ว assign ผ่าน **Admin → Users → Edit → Assign role** หรือ **Keycloak → Users → Role mapping** ออกจากระบบแล้วเข้าใหม่หลังเปลี่ยน Role หากบัญชีมีหลาย Role แอปจะเลือกตามลำดับ Admin → Doctor → Nurse → Patient
2. สำหรับ Audit log ให้เพิ่ม `realm-management/view-events` ให้ service account และ scope mapping ของ profile client จากนั้นเปิด **Realm settings → Events → Admin events settings → Save events** เปิด **User events settings → Save events** ด้วยเพื่อบันทึกเหตุการณ์ผู้ใช้ เช่น LOGIN, LOGIN_ERROR และ LOGOUT หน้า Admin → Audit log รวมเหตุการณ์ทั้งสองแบบและกรองประเภทได้ [คู่มือ Keycloak Admin Events](https://www.keycloak.org/docs/26.0.8/server_admin/index.html#_auditing_admin_events)
3. กำหนดทีมแพทย์ผ่าน `emr.admission_care_team` และวอร์ดพยาบาลผ่าน `hr.ward_staff_assignments`

#### ตั้งค่าทะเบียนผู้ป่วย FR-02

1. สร้าง Realm Roles `ROLE_STAFF` และ `ROLE_RECEPTIONIST` สำหรับเจ้าหน้าที่ทะเบียน หากใช้ประเภทบุคลากรเดิม `REGISTRAR` ให้ใช้ `ROLE_REGISTRAR` สำหรับบัญชีเภสัชกรและแคชเชียร์ใช้ `ROLE_PHARMACIST` และ `ROLE_CASHIER` ตามประเภทบัญชี
2. ใช้ Department ID จาก **Admin → Hospital settings → Departments** ฐานที่ลง migration แล้วมีแผนกคัดกรองผู้ป่วยนอก (รหัส 101) และแผนกตรวจอีก 9 แผนกภายใต้ Division OPD
3. เข้าแอปด้วยบัญชี Realm Role `admin` ไปที่ **Admin → Users** แล้วสร้างเจ้าหน้าที่ประเภท **RECEPTIONIST** พร้อม Department ID ที่ได้จากขั้นก่อน เข้าสู่ระบบด้วยบัญชีนี้และเปิด **Patient registry**
4. ลงทะเบียนผู้ป่วยสมมติแล้วนำ HN ไปค้นหา เปิดดู และแก้ไข เจ้าหน้าที่ทะเบียนค้นหาได้ทุกแผนก และส่งผู้ป่วยเดิมเข้าคิวได้จาก **Send to OPD triage**
5. เปิด [Kafka UI](http://127.0.0.1:8081) แล้วดู **Topics → hospital.patient.created → Messages** ตั้งค่าการส่งและสิทธิ์ฐานข้อมูลเพิ่มเติมได้จาก [คู่มือ Kafka](docs/kafka.md)

#### คิว OPD จากพยาบาลถึงแพทย์

1. การบันทึกทะเบียนผู้ป่วยใหม่จะสร้าง OPD visit ในแผนกคัดกรอง (รหัส 101) และเริ่มที่ `TRIAGE_WAITING` พยาบาลกด **Next queue** เพื่อรับเคสเป็น `IN_TRIAGE` และรับได้ทีละหนึ่งเคสต่อคน
2. พยาบาลคัดกรองกรอก **Subject / chief complaint** และเลือกแผนก OPD ใน **Send to department nurse** เพื่อส่งเคสเป็น `VITALS_WAITING`
3. พยาบาลแผนกกด **Next queue** เพื่อรับเคสเป็น `IN_VITALS` แล้วกด **Save vitals and send to doctor** เพื่อบันทึกการวัดและเปลี่ยนสถานะเป็น `WAITING` สำหรับแพทย์
4. แพทย์กด **Next queue** เพื่อเริ่ม `IN_CONSULTATION` เมื่อแผนกไม่มีเคสกำลังตรวจ เคส Waiting เปิดดูรายละเอียดได้ ส่วนฟอร์มบันทึกแสดงเมื่อผู้ใช้มีสิทธิ์บันทึกเคส In consultation
5. หน้า Consult แสดง **Latest recorded vital signs** เหนือ **Medication order** แพทย์กด **Edit** เพื่อแก้ค่าแล้วกด **Save consultation** ระบบเพิ่มบันทึกใหม่และเก็บค่าเดิมไว้ในประวัติ การจบเคสโดยไม่มีใบสั่งยาจะเปลี่ยนเป็น `COMPLETED` ส่วนการส่งใบสั่งยาจะเปลี่ยนเป็น `PHARMACY`

การสร้างบุคลากรต้องมี `ROLE_STAFF` และ `ROLE_<staff_type>` ใน Keycloak พร้อม Department ID จาก Hospital DB หากเปิดใช้งานไม่สำเร็จกด **Activate** ซ้ำได้ การระงับบัญชีผู้ป่วยที่ผูก HN ต้องใช้ migration สถานะผู้ป่วยตามหัวข้อ Prisma migrations บัญชีฐานข้อมูลต้องมีสิทธิ์เขียน `hr.staff` และอัปเดต `emr.patients` เพื่อจัดการบัญชี รหัสผ่านอยู่ใน Keycloak

เมื่อแพทย์เปิดรายละเอียดจากหน้า Consult หรือเมื่อแพทย์และพยาบาลเปิด Patient care history ระบบตรวจ role claim และขอบเขตผู้ป่วยอีกครั้ง แล้วบันทึกเหตุการณ์ `VIEW_PATIENT_DETAILS` พร้อมบัญชีผู้เปิดดูและรหัสผู้ป่วยไว้ใน SQLite และแสดงใน **Admin → Audit log → User events** ไฟล์เริ่มต้นอยู่ที่ `backend/patient-view-log.sqlite` ตั้ง `PATIENT_VIEW_LOG_PATH` ได้หากต้องการใช้ตำแหน่งจัดเก็บอื่น

### HIS API สำหรับระบบภายนอก

`GET /api/his/patients/:accountId` ใช้ Keycloak access token ผ่านหัวข้อ `Authorization: Bearer <token>` และคืนเฉพาะรหัสบัญชี ชื่อ และนามสกุลของผู้ป่วยหนึ่งคน ตาม `accountId` ใน Keycloak เช่น `PAT-001`

- Client ภายนอกที่อนุญาตค่าเริ่มต้นคือ `external-lab` ใช้ Client Credentials และต้องได้รับ Client Role `patient-read` ของ `his-api`
- Token ต้องมี audience `his-api` ตั้ง Audience Mapper ฝั่ง Keycloak หากยังไม่ได้ตั้ง ปรับชื่อด้วย `KEYCLOAK_HIS_CLIENT_ID` และ `KEYCLOAK_HIS_AUDIENCE` ใน `backend/.env` หากใช้ชื่ออื่น
- API ตอบ `401` สำหรับ token ที่ขาดหรือไม่ผ่านการตรวจสอบ, `403` เมื่อ client หรือ role ไม่ตรง และ `404` เมื่อไม่พบรหัสผู้ป่วย ใช้ `npm --prefix backend test` เพื่อตรวจ middleware

### เปิด Google Login และ Register

1. ใน Google Auth Platform สร้าง OAuth client ประเภท **Web application** แล้วตั้ง Authorized redirect URI ให้ตรงกับช่อง Redirect URI ที่ Keycloak แสดง สำหรับ local และ alias `google` คือ `http://localhost:8080/realms/my-hospital/broker/google/endpoint`
2. ใน realm ของแอปไปที่ **Identity providers → Add provider → Google** ใช้ alias `google` แล้วใส่ Google Client ID และ Secret
3. ตรวจว่า Google provider เปิดใช้งาน และแสดงบนหน้า Login หาก Google OAuth app อยู่ในโหมด **Testing** ให้ตั้งค่าบัญชีทดสอบตามการตั้งค่า Audience ของโปรเจกต์ Google
4. ทดสอบแยกทั้ง **Sign in with Google** จากหน้า Login และ **Sign up with Google** จากหน้า Register ตัวแรกเข้าพอร์ทัล หลังสำเร็จ ตัวหลังกลับหน้า Login

[คู่มือ Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server#creatingcred) · [คู่มือ Google Identity Provider ของ Keycloak](https://www.keycloak.org/docs/latest/server_admin/#_google)

### เปิด Microsoft Login และ Register

1. ใน Keycloak ไปที่ **Identity providers → Add provider → Microsoft** และตั้ง alias เป็น `microsoft` คัดลอก **Redirect URI** ที่ Keycloak แสดง สำหรับ local โดยทั่วไปคือ `http://localhost:8080/realms/my-hospital/broker/microsoft/endpoint`
2. ใน Microsoft Entra **App registrations** เพิ่ม URI นี้เป็น **Web redirect URI** และเปิดสิทธิ์ **Microsoft Graph → Delegated → User.Read** ใส่ Tenant ID ขององค์กร, Application (client) ID และ Client secret ใน Microsoft provider ของ Keycloak แล้วตั้ง **Default scopes** เป็น `User.Read` [คู่มือการลงทะเบียนแอป Microsoft Entra](https://learn.microsoft.com/entra/identity-platform/quickstart-register-app)
3. ตรวจว่า login client ใช้ธีม `app-registration` และ Microsoft provider เปิดให้แสดงบนหน้า Login ปุ่ม Microsoft ใน Login และ Register ขอ `prompt=select_account` เพื่อเปิดหน้าเลือกบัญชี [Microsoft OAuth authorization code flow](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-auth-code-flow)
4. ถ้าต้องการข้ามหน้าทบทวนข้อมูลครั้งแรก ให้ทำสำเนา **First Broker Login** ใน **Authentication → Flows** ปิด **Review Profile** ใน flow ที่คัดลอก แล้วเลือก flow นั้นใน **First login flow override** ของ Microsoft provider คงขั้นตอนยืนยันการเชื่อมบัญชีเดิมไว้ หาก Entra ไม่มีชื่อหรือนามสกุล ให้ตรวจ Required field ใน **Realm settings → User profile** การเปลี่ยนเงื่อนไขช่องบังคับมีผลทั้ง realm [คู่มือ First Login Flow ของ Keycloak](https://www.keycloak.org/docs/26.8.2/server_admin/#_identity_broker_first_login)

หน้าพอร์ทัล อ่านชื่อ นามสกุล และอีเมลจาก token ที่ Keycloak ออกให้แอป โดยใช้ ID token เป็นหลักและ Access token เป็นค่าสำรอง ถ้าไม่มีค่าในทั้งสอง token หน้าพอร์ทัล จะแสดง `—`

### โปรไฟล์และการสมัครบัญชี

บัญชีทั่วไปที่ยังไม่มีข้อมูลเพิ่มเติมจะต้องกรอกวันเกิดและเบอร์มือถือไทย (06, 08, 09 หรือ +66) หลังผ่าน Keycloak ทั้งการสมัครด้วยฟอร์มและผู้ให้บริการภายนอก เซสชันชั่วคราวมีอายุ 15 นาทีและไม่ให้เข้า API ของโรงพยาบาล เมื่อบันทึกแล้วต้องลงชื่อเข้าใช้อีกครั้ง ผู้ดูแล บุคลากร และบัญชีที่มี HN อยู่แล้วไม่ต้องกรอกซ้ำ

ก่อนใช้ให้รัน migration และ db:protect ตามคู่มือด้านบน ตาราง emr.portal_profiles ผูกกับ subject จาก Keycloak เก็บวันเกิดและเบอร์โทรแบบเข้ารหัส โดยไม่สร้าง HN หรือเชื่อมผู้ป่วยจากข้อมูลสมัครเอง การหมุนกุญแจด้วย db:protect ครอบคลุมตารางนี้ด้วย

หน้า Profile ใช้ GET /api/me/profile โหลดข้อมูลตามบัญชีและสิทธิ์ปัจจุบัน บุคลากรเห็นรหัส ตำแหน่ง ฝ่าย แผนก เบอร์โทรที่ปิดบัง และเลขใบอนุญาตถ้ามี ผู้ป่วยเห็นทะเบียนที่ตรงทั้ง HN และบัญชีเท่านั้น เลขบัตรและโทรศัพท์ถูกปิดบังที่ Backend การแก้ไขชื่อผู้ใช้และชื่อบัญชีไม่มีผลกับเวชระเบียนหรือข้อมูล HR

**สถานะการแมป `userType`** Compose เปิด Identity Brokering API V2 แล้ว ส่วนการอ่าน `userType` จาก Graph และ assign `entra-member` หรือ `entra-guest` ยังเป็นงานที่จะเพิ่มใน backend [คู่มือ Identity Brokering API V2](https://www.keycloak.org/docs/26.8.2/server_development/#_identity_broker_token_retrieval)

## Troubleshooting

เริ่มจากดู **DevTools → Network** ว่า request ไหนล้มเหลวและตอบ status อะไร แล้วเทียบกับ log ของ backend และ Keycloak

```sh
docker compose ps
docker compose logs --tail=100 keycloak
curl -fsS http://localhost:3001/health
curl -fsS http://localhost:8080/realms/my-hospital/.well-known/openid-configuration
```

| อาการ                                                        | สิ่งที่ควรตรวจ                                                                                                                                                                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend เปิดแล้วหยุดที่ discovery                            | ตรวจว่า container พร้อมรับคำขอและ `KEYCLOAK_ISSUER` ตรง realm ต้องเปิด discovery URL ได้ก่อน backend จะเริ่ม listen                                                                                               |
| Keycloak ขึ้น `invalid_redirect_uri`                         | เปรียบเทียบ URL ในคำขอกับ **Valid redirect URIs** หรือ **Valid post logout redirect URIs** ของ login client ให้พอร์ตและ path ตรงกัน                                                                               |
| หน้าพอร์ทัล วนกลับ Login หรือ `/api/me` ตอบ `401` หลังล็อกอิน  | ตรวจว่าเบราว์เซอร์ได้รับและส่ง `keycloak.sid`, ใช้ hostname เดียวกันใน local, เปิด React จาก origin ที่ตรงกับ `FRONTEND_URL` และใช้ HTTPS เมื่อเปิด production secure cookie                                      |
| Callback กลับหน้าพอร์ทัล หรือขึ้นข้อผิดพลาดหลังเปิดหลายแท็บ    | ถ้าข้อมูล OIDC ในเซสชันหาย โค้ดจะ redirect ไปหน้าพอร์ทัล เพื่อเริ่มใหม่ ถ้าแท็บอื่นเริ่ม Login หรือ Register ใหม่ ค่า PKCE, state และ nonce รอบก่อนอาจถูกเขียนทับ ลองเริ่ม flow ใหม่ในแท็บเดียว                         |
| สมัครเสร็จแล้วเข้าพอร์ทัล ทันที                                | ตรวจ **Login theme** ของ login client และเอาเมาส์ชี้ **Register** บนหน้า Keycloak ลิงก์ควรชี้ไป `/auth/register` ของ backend ถ้าธีมไม่ขึ้นในรายการให้รัน `docker compose up -d keycloak` แล้วรีเฟรช Admin Console |
| Back to Login แล้วล็อกอินสำเร็จแต่กลับหน้า Login อีกครั้ง    | ลิงก์ Back to Login บนธีมยังใช้ปลายทางเดิมของ Keycloak หากกลับมาในรอบสมัครเดิม backend อาจยังอ่าน `registering=true` เปิดแอปใหม่เพื่อเริ่มรอบ `/auth/login` แล้วทดสอบซ้ำ                                          |
| ปุ่ม Google ไม่ขึ้น หรือ Google ขึ้น `redirect_uri_mismatch` | ตรวจ alias `google`, สถานะ provider, ธีม `app-registration` และ Authorized redirect URI ใน Google ให้ตรงกับที่ Keycloak แสดง                                                                                      |
| ปุ่ม Microsoft ไม่ขึ้นหรือไม่เปิดหน้าเลือกบัญชี | ตรวจ alias `microsoft`, สถานะ provider และธีม `app-registration` ลิงก์ควรผ่าน `/auth/login/microsoft` หรือ `/auth/register/microsoft` |
| Microsoft ขอกรอกข้อมูลหรือรหัสผ่าน Keycloak ครั้งแรก | ตรวจ First Broker Login flow และช่องบังคับ ถ้าเป็นขั้นตอนเชื่อมบัญชีที่มีอีเมลหรือ Username ซ้ำ ให้ยืนยันบัญชีเดิมตาม flow |
| แก้โปรไฟล์หรือโหลดรายการผู้ใช้แล้วได้ `503`                  | ตรวจ `KEYCLOAK_PROFILE_CLIENT_ID` และ `KEYCLOAK_PROFILE_CLIENT_SECRET` ว่าตั้งทั้งคู่ใน `backend/.env` และรีสตาร์ต backend หลังแก้                                                                                |
| แก้โปรไฟล์หรือจัดการผู้ใช้แล้วได้ `502`                      | Backend ได้การปฏิเสธจาก Admin API ให้ตรวจ `kc-admin-api` เป็น Default scope ของ profile client หาก upstream ตอบ `401` และตรวจ `manage-users` ใน role ของ service account กับ scope mapping หาก upstream ตอบ `403` |
| ผู้ใช้มองไม่เห็นส่วน Users หรือ API ตอบ `403`                | ตรวจว่า account ของคนที่ล็อกอินได้ **Realm Role `admin`** จาก realm ของแอป แล้วออกและเข้าสู่ระบบใหม่ ตรวจ `isAdmin` ใน response ของ `/api/me`                                                                     |
| Role ไม่ขึ้น หรือชื่อ Role หายบางตัว                         | ตรวจว่า Role อยู่ใน token ของ login client และดูรายการที่ `userForResponse()` กรองออก ถ้าเพิ่ง assign ให้ล็อกอินใหม่                                                                                              |
| บันทึกชื่อหรือสร้างผู้ใช้แล้วได้ `400` หรือ `409`            | `400` ให้ตรวจเงื่อนไขฟอร์ม กฎ User Profile และ Password Policy ใน realm ส่วน `409` ให้ตรวจชื่อผู้ใช้หรืออีเมลที่ซ้ำตาม operation                                                                                  |

### ตรวจหลังแก้โค้ดหรือตั้งค่า

```sh
node --check backend/src/server.js
npm --prefix frontend run lint
npm --prefix frontend run build
docker compose config --quiet
```

1. ใช้หน้าต่างไม่ระบุตัวตนทดสอบเปิดแอป ล็อกอิน และ Logout ตรวจว่ากลับไปหน้า Login ของ Keycloak
2. สมัครบัญชีทดสอบผ่านฟอร์ม, Google และ Microsoft กรอกข้อมูลขั้นที่สองแล้วตรวจว่ากลับหน้า Login ก่อนเข้าสู่ระบบเอง สำหรับ Microsoft ให้ตรวจว่ามีหน้าเลือกบัญชีและโปรไฟล์บนหน้า Patient ตรงกับข้อมูลที่ Keycloak ส่งมา
3. ล็อกอินด้วยบัญชี Patient แก้โปรไฟล์ แล้วออกและเข้าใหม่เพื่อตรวจว่าค่าคงอยู่ ตรวจว่า API จัดการผู้ใช้ตอบ `403` สำหรับบัญชีนี้
4. ล็อกอินด้วยบัญชีที่มี Realm Role `admin` ตรวจรายการ เพิ่มบัญชีทดสอบ และลบบัญชีทดสอบที่เพิ่งสร้าง และตรวจ Audit log
