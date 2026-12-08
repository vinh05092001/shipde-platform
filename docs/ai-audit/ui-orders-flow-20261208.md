# Audit luồng đơn hàng · 08/12/2026

Mốc kiểm tra `6c0786f09`, nhánh `fix/feat-com-01-orders-flow-ui`.

## Quyết định cần chốt

- [FEAT-COM-01](../product-spec/work-items/FEAT-COM-01.md) đã MERGED cho tìm kiếm toàn cục, PR #464. Work Item và dòng đăng ký đều trỏ tới `feat/feat-com-01`. Phạm vi đã duyệt của mục này không bao gồm đợt sửa luồng đơn hàng.
- [FEAT-SRC-02 D25](../product-spec/work-items/FEAT-SRC-02.md) yêu cầu hiển thị mã tra cứu cả khi mở đơn từ kết quả nạp thành công. Brief 08/12 yêu cầu chỉ hiện khi lỗi. Màn hiện tại thực thi D25 tại `order-ingestion/OrderView.tsx`.

## Phát hiện ban đầu

| Mức | Màn | Bằng chứng và việc cần sửa |
| --- | --- | --- |
| P1 | Bốn trang chỉ mục | Thiếu trang cho `/orders`, `/shipments`, `/returns` và `/reconciliation`. Chọn đích từ danh sách điều hướng đã lọc quyền của phiên hiện tại. |
| P1 | Tạo đơn | Khi kiểm tra tại máy thất bại, `SourceOrderForm` trả về ngay sau khi ghi lỗi. Người dùng ở nút lưu cuối trang phải tự tìm trường lỗi đầu tiên. |
| P1 | Nhập CSV | Thay nội dung CSV sau khi xem trước vẫn giữ kết quả của nội dung cũ. Nút lưu có thể gửi nội dung mới khi người dùng đang đọc kết quả cũ. |
| P2 | Khôi phục nháp | Tiêu đề “Lựa chọn vận chuyển” không nêu tác vụ khôi phục. |
| P2 | Báo giá và chọn hãng | Màn báo giá, định tuyến và giải thích gợi ý đều dùng tiêu đề dài kèm đoạn mô tả trước thao tác chính. |

## Bằng chứng

GET trực tiếp tới preview cổng 3200, không kèm phiên, nhận HTTP 404 cho cả bốn đường dẫn chỉ mục.

28 ảnh OWNER tại `C:/Users/gumac/AI/shipde-ops/shots/1208-wave/orders-flow/before/`, gồm 14 đường dẫn ở 1440 và 390 px. Đã so SHA-256 với bộ ảnh gốc. Các trang chi tiết dùng ID chưa có trong bộ ảnh OWNER này.

## Kết quả lượt này

| Mức | Màn | Trạng thái |
| --- | --- | --- |
| P1 | Bốn trang chỉ mục | Đã sửa. Chuyển tới đích đầu tiên trong menu đã lọc quyền. Không có đích thì hiện “Thiếu quyền”. |
| P1 | Tạo đơn | Đã sửa. Lỗi tại máy hoặc từ API đưa con trỏ về trường lỗi đầu tiên. Biểu mẫu chia bước 1–4, phần tóm tắt nằm cạnh nút lưu. |
| P1 | Nhập CSV | Đã sửa. Sửa nội dung sẽ xóa kết quả xem trước. Chỉ lưu được sau khi đã xem trước đúng nội dung hiện tại. Thêm thanh bước. |
| P2 | Khôi phục nháp, báo giá, chọn hãng | Để lượt sau. |

Quyết định của người vận hành: ghi nhận thay đổi vào Work Item sở hữu đường dẫn. Hợp đồng PR chỉ cho phép sửa một tệp Work Item, nên PR này ghi vào FEAT-COM-01. Phần ghi nhận cho FEAT-SRC-01 và FEAT-IMP-03 sẽ đi trong PR riêng. Theo FEAT-SRC-02 D25, mã tra cứu vẫn giữ ở `OrderView`. Việc thu gọn mã này thành một dòng mờ có nút sao chép để lượt sau.

Ảnh sau khi sửa nằm ở `C:/Users/gumac/AI/shipde-ops/shots/1208-wave/orders-flow/after/`, chụp với vai OWNER và kho ở 1440 và 390 px. Shop xem thử không có kho đang hoạt động, nên ảnh biểu mẫu đã điền được chụp từ bộ kiểm thử dùng dữ liệu giả lập.
