const requestMessages = new Map([
    ['entity.parse.failed', 'Dữ liệu JSON không hợp lệ. Hãy kiểm tra dấu ngoặc, dấu phẩy và dấu ngoặc kép.'],
    ['entity.too.large', 'Dữ liệu gửi lên vượt quá kích thước cho phép.'],
    ['charset.unsupported', 'Bộ ký tự của dữ liệu gửi lên không được hỗ trợ.'],
    ['encoding.unsupported', 'Cách mã hóa dữ liệu gửi lên không được hỗ trợ.'],
    ['request.size.invalid', 'Kích thước dữ liệu gửi lên không khớp với yêu cầu.'],
    ['request.aborted', 'Yêu cầu bị ngắt trước khi nhận đủ dữ liệu.'],
]);

function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);

    const status = err.status || 500;
    if (status >= 500) {
        console.error(err);
        return res.status(status).json({ message: 'Đã xảy ra lỗi máy chủ. Vui lòng thử lại sau.' });
    }

    const message = err instanceof URIError
        ? 'Đường dẫn yêu cầu không hợp lệ.'
        : requestMessages.get(err.type) || err.message || 'Yêu cầu không hợp lệ.';
    res.status(status).json({ message });
}
module.exports = errorHandler;
