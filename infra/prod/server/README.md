# Đưa Ship Dễ lên máy chủ Ubuntu 24.04

Cài máy lần đầu bằng `sudo ./install.sh`. Mỗi lần phát hành dùng `sudo ./deploy.sh main`. Thực hiện các lệnh từ thư mục `infra/prod/server` trong bản Git dành cho quản trị viên.

## 1. Thuê máy và thử đường quản trị

Chọn Ubuntu Server 24.04 LTS, kiến trúc amd64 hoặc arm64, có console cứu hộ của nhà cung cấp. Dùng một máy dành riêng cho Ship Dễ. Chừa dung lượng cho năm bản đã build, thư mục build tạm, dữ liệu và một ổ riêng cho bản sao PostgreSQL. Chuẩn bị thêm nơi lưu bản sao ngoài máy.

Nhờ người quản trị thiết lập WireGuard hoặc Tailscale tự chạy khi bật máy. Với WireGuard, đặt `ListenPort` cố định trong phần `[Interface]` của `/etc/wireguard/<tên-giao-diện>.conf` và áp dụng cho giao diện đang chạy. Ví dụ `ListenPort = 51820`. Người quản trị cần một tài khoản riêng có quyền `sudo`, khóa SSH và thuộc nhóm `shipde-admins`. Mở console cứu hộ, đăng nhập bằng **khóa SSH tới địa chỉ VPN, cổng 22** rồi thử `sudo -v`. Giữ phiên này và console mở suốt lúc cài. [Hướng dẫn quản trị máy](../hardening/admin-access.md)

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
sudo install -d -m 0700 /etc/shipde
sudo test -e /etc/shipde/config.env || sudo install -m 0600 config.env.example /etc/shipde/config.env
sudoedit /etc/shipde/config.env
```

Điền tên miền, đường dẫn tuyệt đối của ba file TLS và các ô `SMTP_*`. Mỗi dòng là `TÊN=giá trị`, giữ nguyên ký tự của mật khẩu. Điền đúng tên giao diện VPN. Có thể thêm URL nhận cảnh báo. Giữ `CARRIER_MODE=disabled` và để trống thông tin hãng khi chưa có tài khoản thật.

Mật khẩu của ba tài khoản DB, Redis, hai tài khoản MinIO và bốn khóa ứng dụng có thể để trống. Trình cài sinh giá trị ngẫu nhiên một lần và giữ lại khi chạy lại. Thông tin được lưu trong `/etc/shipde/secrets.json` (chỉ root) và các file môi trường riêng của từng dịch vụ. Sao lưu cả thư mục vào kho mật khẩu được mã hóa và lập đủ ba bản theo hướng dẫn giữ khóa. Để đổi một khóa đang sử dụng, làm theo quy trình luân chuyển khóa. [Quy trình giữ khóa](../recovery/KEY-CUSTODY.md)

API, worker, web và migration chạy dưới bốn tài khoản hệ thống riêng. systemd đọc file môi trường của từng tài khoản dưới quyền root. Các file này thuộc `root:root` với quyền `0600`. Trình cài tạo `DATABASE_URL` khác nhau cho API, worker và migration. Mật khẩu hãng GHN/GHTK theo từng shop được nhập trong ứng dụng. [Hợp đồng biến môi trường](../README.md#environment-and-secret-contract-name-only)

## 4. Cài máy

```bash
sudo ./install.sh
```

Khi lệnh báo đã áp dụng SSH và tường lửa, **mở cửa sổ mới ngay**. Kết nối qua VPN bằng khóa rồi xác nhận trước khi hết 10 phút kể từ lúc bắt đầu áp dụng. Thực hiện bước này ngay cả khi cửa sổ cài đặt vẫn đang chạy.

```bash
ssh -o ControlPath=none <tài-khoản>@<địa-chỉ-VPN>
cd /opt/shipde-src/infra/prod/server
sudo ./install.sh --confirm-access
```

Đợi thông báo đã xác nhận trước khi đóng phiên cũ. Nếu kết nối mới thất bại hoặc hết giờ, máy tự khôi phục cấu hình SSH và tường lửa trước đó. Sau khi khôi phục, kiểm tra VPN hoặc dùng console cứu hộ rồi chạy lại bước `access`.

Trình cài tiếp tục với Bun, PostgreSQL 16, PgBouncer, Redis, MinIO, Caddy, nginx và lịch sao lưu. Dữ liệu và ứng dụng nghe trên loopback. nginx nhận HTTPS qua Cloudflare. Dịch vụ ứng dụng bắt đầu khi phát hành bản đầu tiên. Lần đầu cài MinIO cần tải và biên dịch máy chủ MinIO rồi kiểm tra SHA-256 của bản `mc` mà MinIO phát hành. [Thứ tự cài máy](../hardening/README.md#order-of-work-on-a-fresh-server) · [Bản phát hành mc](https://github.com/minio/mc/releases/expanded_assets/RELEASE.2025-08-13T08-35-41Z)

Để xem trước, chạy `./install.sh --dry-run`. Mỗi dòng có tên bước trong ngoặc vuông. `sudo ./install.sh --only access` áp dụng lại cả SSH và tường lửa, kèm bước xác nhận từ kết nối mới. Sau khi chỉnh thông tin ứng dụng trong `config.env`, chạy `sudo ./install.sh --only environment` để tạo lại file dịch vụ.

Lịch sao lưu cần ổ đĩa, kho ngoài máy và thông tin truy cập thật. Hoàn thành checklist để tạo stanza, lưu WAL, thiết lập hai kho, lấy bản full đầu tiên, cấu hình mirror và diễn tập khôi phục. Các unit và chương trình đã được cài ở bước này. Sau khi có các file môi trường tương ứng, chạy `sudo ./install.sh --only backup`. [Checklist sao lưu và khôi phục](../recovery/SERVER-SETUP-CHECKLIST.md)

## 5. Phát hành

```bash
sudo ./deploy.sh main
```

Lệnh lấy đúng commit từ `origin`, build API, web, worker bằng Bun dưới tài khoản riêng và giao bản đã build cho root. Các kiểm tra cấu hình chạy dưới tài khoản của từng dịch vụ. Nếu đã cấu hình pgBackRest, máy chờ sao lưu PostgreSQL thành công rồi mới chạy migration bằng `shipde-migrate`. Sau đó máy chuyển `current`, khởi động lại ba dịch vụ và chờ API, worker và web sẵn sàng. systemd khôi phục bản trước nếu kích hoạt thất bại hoặc vượt quá 150 giây. Nếu máy khởi động lại giữa lúc chuyển bản, dịch vụ khôi phục xử lý lần chuyển dang dở trước khi ứng dụng khởi động. Sau lần phát hành thành công, máy giữ tối đa năm bản.

Lần sau dùng lại lệnh trên, hoặc thay `main` bằng tag/SHA đã duyệt. Chỉ triển khai mã tin cậy. Trước khi nâng cấp máy đang phục vụ khách, xác nhận có bản sao gần nhất. Với bảng đã có nhiều dữ liệu, xây trước và đối chiếu các chỉ mục được nêu trong hướng dẫn triển khai. [Chỉ mục trên bảng lớn](../README.md#prebuild-list-and-search-indexes-on-large-postgresql-tables)

`deploy.sh` đối chiếu tên và checksum migration đã áp dụng trong PostgreSQL với bản định phát hành. Lệnh dừng nếu thiếu migration hoặc checksum khác. Sau khi chạy migration, lệnh đối chiếu toàn bộ lịch sử trước khi ghi nhận bản tương thích. Khi cần quay lại, dùng `sudo ./rollback.sh` để kiểm tra bản trước có phù hợp với schema hiện tại hay không.

Nhờ nhóm kỹ thuật áp dụng quy tắc **mở rộng rồi thu gọn (expand/contract)**. Bản có migration phải giữ tương thích với ứng dụng đang chạy, kể cả khi migration hoặc kích hoạt dừng giữa chừng. Thêm cột, bảng hoặc định dạng mới trước, rồi phát hành ứng dụng có thể dùng cả hai. Chỉ bỏ phần cũ trong lần phát hành sau khi cả bản đang chạy và bản dự kiến dùng để khôi phục đã thôi dùng phần đó.

Mỗi bản ghi dấu vết các migration PostgreSQL đã áp dụng. Sau khi schema thay đổi, bộ cài chỉ giữ bản đang phục vụ lúc đổi schema làm ngoại lệ quay lại. Ví dụ B đang chạy, C đổi schema rồi lỗi readiness. Máy trở về B và `rollback.sh` sẽ từ chối A nếu A được chuẩn bị cho schema cũ hơn. Lệnh cũng dừng nếu lịch sử migration chưa được xác minh. Nhờ quản trị viên dùng checklist khôi phục dữ liệu khi cần quay xa hơn.

### Quyết định bảo mật

Build chạy mã từ repository của chính chủ hệ thống sau khi đã được duyệt, với `bun install --frozen-lockfile`. Tính toàn vẹn của các gói phụ thuộc dựa vào mã băm trong lockfile. Bước kiểm tra cấu hình và migration chỉ nhận thông tin xác thực production khi chạy từ cây phát hành đã niêm phong thuộc root, sau khi tài khoản build đã dừng mọi tiến trình và mất toàn bộ quyền ghi vào cây, gồm cả `node_modules` và `dist`. Rủi ro còn lại là một gói phụ thuộc độc hại đã được khóa phiên bản, giống như khi ứng dụng đang chạy.

## 6. Kiểm tra rồi mới mở DNS

```bash
sudo ./check.sh
```

Mỗi dòng `OK` hoặc `LỖI` cho biết trạng thái dịch vụ, địa chỉ đang nghe, luật tường lửa, kết quả HTTP, tuổi bản sao hoặc dung lượng đĩa. Lệnh trả mã khác 0 nếu có lỗi, kể cả khi thiếu bản sao đầu tiên. Hoàn tất sao lưu, kiểm tra một lần gửi email thật và thử khôi phục trước khi đón khách.

Trên Cloudflare, bật proxy cho cả hai tên miền, chọn **Full (strict)**, cấu hình Authenticated Origin Pulls riêng của vùng và chuyển HTTP sang HTTPS ở Cloudflare. Kiểm tra cả trang web lẫn API theo runbook. [Các bước DNS](../hardening/origin-ip-hiding.md) · [Kiểm tra TLS và CDN](../phase-4-tls-cdn.md)

## Khi có lỗi

| Thông báo hoặc tình huống               | Việc cần làm                                                                                                                                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Không xác minh được SSH/VPN             | Giữ console mở. Kiểm tra nhóm tài khoản, đường VPN, khóa SSH và cổng 22. Với WireGuard, kiểm tra cổng cố định trùng với cổng đang chạy. Nếu hết giờ xác nhận, đợi khôi phục rồi chạy lại `sudo ./install.sh --only access`. |
| Sai SHA-256 hoặc lỗi tải gói            | Kiểm tra mạng và dung lượng, chạy lại bước bị lỗi. Bản tải phải vượt qua kiểm tra trước khi cài.                                                                                                                            |
| nginx hoặc Caddy lỗi                    | Kiểm tra tên miền, file chứng chỉ, CA riêng của vùng và quyền đọc. Xem `sudo journalctl -u nginx -u caddy -n 40`.                                                                                                           |
| Build hoặc migration lỗi                | Bản đang phục vụ vẫn ở `current`. Nhờ người quản trị đối chiếu migration thiếu/thất bại và bản sao gần nhất trước khi thử lại.                                                                                              |
| Không đạt readiness sau khi chuyển bản  | systemd khôi phục bản trước. Lần đầu chưa có bản trước thì dừng ba ứng dụng. Kiểm tra `sudo journalctl -u shipde-release-activate -u shipde-release-recover -n 60`, rồi kiểm tra SMTP, PostgreSQL, Redis và MinIO.          |
| Muốn quay lại bản vừa thay              | Chạy `sudo ./rollback.sh`, rồi `sudo ./check.sh`. Quay lại ứng dụng giữ nguyên dữ liệu và schema. Khôi phục dữ liệu theo checklist PITR khi người quản trị xác nhận cần thiết.                                              |
| Backup quá hạn hoặc thiếu bản ngoài máy | Kiểm tra ổ đĩa và kho ngoài máy. Theo checklist để lấy một bản mới và chứng minh khôi phục thành công.                                                                                                                      |

Khi nhờ hỗ trợ, gửi tên bước, giờ và dòng lỗi đã che thông tin riêng. Giữ file môi trường, khóa TLS và webhook trong kho mật khẩu.
