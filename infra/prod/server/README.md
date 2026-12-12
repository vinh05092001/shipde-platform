# Đưa Ship Dễ lên máy chủ Ubuntu 24.04

Cài máy lần đầu bằng `sudo ./install.sh`. Mỗi lần phát hành dùng `sudo ./deploy.sh main`. Thực hiện các lệnh từ thư mục `infra/prod/server` trong bản Git dành cho quản trị viên.

## 1. Thuê máy và thử đường quản trị

Chọn Ubuntu Server 24.04 LTS, kiến trúc amd64 hoặc arm64, có console cứu hộ của nhà cung cấp. Dùng một máy dành riêng cho Ship Dễ. Chừa dung lượng cho năm bản đã build, bộ nhớ đệm khi build Bun/MinIO, dữ liệu và một ổ riêng cho bản sao PostgreSQL. Chuẩn bị thêm nơi lưu bản sao ngoài máy.

Nhờ người quản trị thiết lập WireGuard hoặc Tailscale tự chạy khi bật máy. Người quản trị cần một tài khoản riêng có quyền `sudo`, khóa SSH và thuộc nhóm `shipde-admins`. Mở console cứu hộ. Từ cửa sổ thứ hai, đăng nhập bằng **khóa SSH tới địa chỉ VPN, cổng 22** và thử `sudo -v`. Thử lại sau khi khởi động lại máy. Giữ một phiên VPN và console mở suốt lúc cài. [Hướng dẫn quản trị máy](../hardening/admin-access.md)

Chuẩn bị hai tên miền khác nhau cho trang web và API, thông tin SMTP gửi email đã xác minh, chứng chỉ Cloudflare Origin CA cho cả hai tên miền, khóa riêng của nó và CA cho chứng chỉ Authenticated Origin Pulls của riêng vùng Cloudflare. Đặt ba file chứng chỉ ở vị trí chỉ quản trị viên sửa được. [Hướng dẫn TLS](../phase-4-tls-cdn.md)

## 2. Chép mã nguồn

Chép thư mục Git (gồm `.git`) hoặc clone kho vào `/opt/shipde-src`. Nếu chép bản ZIP, điền địa chỉ kho vào `GIT_REMOTE` ở bước 3 và dùng địa chỉ đó thay cho `origin` trong lệnh kiểm tra dưới đây. Đặt bản này dưới quyền quản lý của root. Tài khoản chạy dịch vụ chỉ đọc bản đã phát hành trong `/opt/shipde/current`. Với kho riêng tư, cấu hình cho root một khóa Git chỉ đọc. Lệnh sau phải tìm được nhánh `main` mà không yêu cầu nhập mật khẩu. Kho chép từ Windows cần giữ định dạng dòng LF và quyền chạy của các file shell.

```bash
cd /opt/shipde-src
sudo git ls-remote --exit-code origin refs/heads/main
cd infra/prod/server
```

Nếu cách chép file làm mất quyền chạy, dùng `sudo chmod 0755 install.sh deploy.sh rollback.sh check.sh` ngay trong thư mục này.

## 3. Điền config.env

Tạo bản riêng ngoài kho Git. Chỉ thực hiện lệnh chép lần đầu.

```bash
sudo install -d -m 0750 /etc/shipde
sudo test -e /etc/shipde/config.env || sudo install -m 0600 config.env.example /etc/shipde/config.env
sudoedit /etc/shipde/config.env
```

Điền tên miền, đường dẫn tuyệt đối của ba file TLS và các ô `SMTP_*`. Mỗi dòng là `TÊN=giá trị`, giữ nguyên ký tự của mật khẩu. Điền đúng tên giao diện VPN. Chỉ đặt `VPN_SSH_CONFIRMED=yes` sau khi hoàn tất bước 1. Có thể thêm URL nhận cảnh báo. Giữ `CARRIER_MODE=disabled` và để trống thông tin hãng khi chưa có tài khoản thật.

Mật khẩu của ba tài khoản DB, Redis, hai tài khoản MinIO và bốn khóa ứng dụng có thể để trống. Trình cài sinh giá trị ngẫu nhiên một lần và giữ lại khi chạy lại. Thông tin được lưu trong `/etc/shipde/secrets.json` (chỉ root) và các file môi trường riêng của từng dịch vụ. Sao lưu cả thư mục vào kho mật khẩu được mã hóa và lập đủ ba bản theo hướng dẫn giữ khóa. Để đổi một khóa đang sử dụng, làm theo quy trình luân chuyển khóa. [Quy trình giữ khóa](../recovery/KEY-CUSTODY.md)

Các tên biến ứng dụng lấy từ `packages/config/src`, mã API/web và hợp đồng môi trường sản xuất. Các tên `DB_*_PASSWORD`, `ADMIN_IFACE`, `VPN_SSH_CONFIRMED` và đường dẫn chứng chỉ là đầu vào cho trình cài. Trình cài tạo `DATABASE_URL` khác nhau cho API, worker và migration. Mật khẩu hãng GHN/GHTK theo từng shop được nhập trong ứng dụng. [Hợp đồng biến môi trường](../README.md#environment-and-secret-contract-name-only)

## 4. Cài máy

```bash
sudo ./install.sh
```

Lệnh chuẩn bị gói hệ thống, tài khoản, file môi trường, bảo vệ SSH và tường lửa theo thứ tự trong bộ hardening. Sau đó lệnh cài Bun, PostgreSQL 16, PgBouncer, Redis, MinIO, ba dịch vụ ứng dụng, Caddy, nginx và các lịch sao lưu. Dữ liệu và ứng dụng nghe trên loopback. nginx nhận HTTPS qua Cloudflare. Dịch vụ ứng dụng bắt đầu khi phát hành bản đầu tiên. Lần đầu cài MinIO cần tải và biên dịch mã nguồn. [Thứ tự cài máy](../hardening/README.md#order-of-work-on-a-fresh-server)

Để xem trước, chạy `./install.sh --dry-run`. Mỗi dòng có tên bước trong ngoặc vuông. Sau khi sửa lỗi, chạy lại toàn bộ lệnh hoặc dùng `sudo ./install.sh --only firewall` để chạy lại một bước đã đủ điều kiện. Sau khi chỉnh thông tin trong config.env, chạy lại trình cài để tạo các file dịch vụ.

Lịch sao lưu cần ổ đĩa, kho ngoài máy và thông tin truy cập thật. Hoàn thành checklist để tạo stanza, lưu WAL, thiết lập hai kho, lấy bản full đầu tiên, cấu hình mirror và diễn tập khôi phục. Các unit và chương trình đã được cài ở bước này. Sau khi có các file môi trường tương ứng, chạy `sudo ./install.sh --only backup`. [Checklist sao lưu và khôi phục](../recovery/SERVER-SETUP-CHECKLIST.md)

## 5. Phát hành

```bash
sudo ./deploy.sh main
```

Lệnh lấy đúng commit từ `origin`, cài theo lockfile và build API, web, worker bằng tài khoản build riêng. Lệnh chạy migration một lần qua cổng PostgreSQL 5432, chuyển liên kết `current` bằng phép đổi tên nguyên tử, rồi khởi động lại ba dịch vụ. Trong vòng 90 giây, API và worker phải báo sẵn sàng, trang web phải trả HTTP 200. Máy giữ năm bản, gồm bản đang dùng và bản để quay lại.

Lần sau dùng lại lệnh trên, hoặc thay `main` bằng tag/SHA đã duyệt. Chỉ triển khai mã tin cậy. Trước khi nâng cấp máy đang phục vụ khách, xác nhận có bản sao gần nhất và migration tương thích với cả bản ứng dụng trước. Với bảng đã có nhiều dữ liệu, xây trước và đối chiếu các chỉ mục được nêu trong hướng dẫn triển khai. [Chỉ mục trên bảng lớn](../README.md#prebuild-list-and-search-indexes-on-large-postgresql-tables)

## 6. Kiểm tra rồi mới mở DNS

```bash
sudo ./check.sh
```

Mỗi dòng `OK` hoặc `LỖI` cho biết trạng thái dịch vụ, địa chỉ đang nghe, luật tường lửa, kết quả HTTP, tuổi bản sao hoặc dung lượng đĩa. Lệnh trả mã khác 0 nếu có lỗi, kể cả khi thiếu bản sao đầu tiên. Hoàn tất sao lưu, kiểm tra một lần gửi email thật và thử khôi phục trước khi đón khách.

Trên Cloudflare, bật proxy cho cả hai tên miền, chọn **Full (strict)**, cấu hình Authenticated Origin Pulls riêng của vùng và chuyển HTTP sang HTTPS ở Cloudflare. Kiểm tra cả trang web lẫn API theo runbook. [Các bước DNS](../hardening/origin-ip-hiding.md) · [Kiểm tra TLS và CDN](../phase-4-tls-cdn.md)

## Khi có lỗi

| Thông báo hoặc tình huống | Việc cần làm |
|---|---|
| Không xác minh được SSH/VPN | Giữ console mở. Kiểm tra nhóm tài khoản, đường VPN, đăng nhập khóa và cổng 22 rồi chạy lại từ phiên SSH qua VPN. |
| Sai SHA-256 hoặc lỗi tải gói | Kiểm tra mạng và dung lượng, chạy lại bước bị lỗi. Bản tải phải vượt qua kiểm tra trước khi cài. |
| nginx hoặc Caddy lỗi | Kiểm tra tên miền, file chứng chỉ, CA riêng của vùng và quyền đọc. Xem `sudo journalctl -u nginx -u caddy -n 40`. |
| Build hoặc migration lỗi | Bản đang phục vụ vẫn ở `current`. Nhờ người quản trị đối chiếu migration thiếu/thất bại và bản sao gần nhất trước khi thử lại. |
| Không đạt readiness sau khi chuyển bản | Trình triển khai quay lại bản đang chạy trước đó. Lần đầu chưa có bản trước thì dừng ba ứng dụng. Xem `sudo journalctl -u shipde-api -u shipde-web -u shipde-worker -n 60`, kiểm tra SMTP, PostgreSQL, Redis và MinIO. |
| Muốn quay lại bản vừa thay | Chạy `sudo ./rollback.sh`, rồi `sudo ./check.sh`. Quay lại ứng dụng giữ nguyên dữ liệu và schema. Khôi phục dữ liệu theo checklist PITR khi người quản trị xác nhận cần thiết. |
| Backup quá hạn hoặc thiếu bản ngoài máy | Kiểm tra ổ đĩa và kho ngoài máy. Theo checklist để lấy một bản mới và chứng minh khôi phục thành công. |

Khi nhờ hỗ trợ, gửi tên bước, giờ và dòng lỗi đã che thông tin riêng. Giữ file môi trường, khóa TLS và webhook trong kho mật khẩu.
