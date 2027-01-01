# Nejiu Coffee

Web pemesanan untuk kafe: menu dengan foto 3D, pilihan per menu (gula, es, level pedas, topping), keranjang, cek pesanan, dan halaman admin.

![Halaman menu Nejiu Coffee](docs/screenshot.png)

Dibuat dengan Node.js dan SQLite bawaan Node. Tidak ada paket npm yang perlu dipasang.

## Menjalankan

Butuh Node.js 22.13 atau lebih baru.

```bash
cp .env.example .env
npm start
```

Buka <http://localhost:3014>. Database dibuat otomatis di `data/` dan diisi dari `seed/`.

Halaman admin ada di <http://localhost:3014/admin>. Isi `ADMIN_PASSWORD` di `.env`, nyalakan ulang server, lalu masuk dengan user `admin`.

## Tes

```bash
npm test
```

Tes memakai database sementara, jadi data asli tidak tersentuh.

## Demo di Vercel

Vercel hanya memasang halaman dan menunya (`vercel.json`). Pesanan, cek pesanan, dan admin mati di sana, karena database SQLite butuh server dengan disk.

## Susunan folder

```text
public/              Semua yang boleh dibuka browser
  index.html, app.js, styles.css
  assets/options.js  Aturan pilihan dan harga, dipakai web dan server
  assets/relief.js   Efek foto 3D
  assets/nejiu/      Foto menu dan peta kedalamannya (*-depth.webp)
  assets/vendor/     Motion (animasi, lisensi MIT)
src/                 Server, grup pilihan, dan halaman admin
seed/                Isi awal menu dan pilihannya
scripts/             Pembuat menu untuk demo
tests/               Tes API
docs/                Audit pilihan untuk 69 menu
data/                Database lokal, tidak ikut ke git
```

`seed/options.json` hanya dibaca sekali, saat tabel pilihan pertama dibuat. Setelah itu pilihan diatur dari admin.

## Pengaturan

| Nama di `.env` | Kegunaan |
|---|---|
| `PORT` | Port server, bawaan 3014 |
| `ADMIN_PASSWORD` | Password admin. Kosong berarti admin mati |
| `DUITKU_*` | Pembayaran Duitku |
| `DATABASE_PATH` | Lokasi database lain, boleh dikosongkan |

## API

| Jalur | Akses |
|---|---|
| `GET /api/health` | Umum |
| `GET /api/products?search=&category=&sort=` | Umum |
| `GET /api/categories` | Umum |
| `POST /api/orders` | Umum |
| `GET /api/orders/:nomor` | Umum, pakai nomor `SC-...` |
| `POST /api/orders/:nomor/payment` | Umum, pakai nomor `SC-...` |
| `GET /api/payment/config` | Umum |
| `POST /api/payments/duitku/callback` | Duitku, dicek tanda tangannya |
| `GET /api/orders` | Admin |
| `PATCH /api/orders/:id/status` | Admin |
| `PATCH /api/orders/:id/payment-status` | Admin |
| `PATCH /api/products/:id/availability` | Admin |
| `GET /api/admin/menu` | Admin |
| `POST /api/admin/groups` | Admin |
| `PUT`, `DELETE /api/admin/groups/:id` | Admin |
| `PATCH /api/admin/products/:id` | Admin |

Contoh membuat pesanan:

```bash
curl -X POST http://localhost:3014/api/orders \
  -H "Content-Type: application/json" \
  -d '{"customer":{"name":"Budi","phone":"08123456789"},"orderType":"pickup","items":[{"id":3,"quantity":2,"note":"Tanpa sedotan"}]}'
```

`items[].options` berisi daftar id pilihan dari `GET /api/products`. Kalau tidak dikirim, pilihan bawaan dipakai. Harga selalu dihitung ulang di server.

## Sebelum online

- Server hanya menerima akses dari komputer yang sama (`127.0.0.1`). Pasang di belakang HTTPS.
- Percobaan password admin dan jumlah pesanan belum dibatasi.
- Kolom email dan nomor `+62` masih ditolak server.
- Pembayaran Duitku, termasuk callback, belum diuji sampai selesai.
