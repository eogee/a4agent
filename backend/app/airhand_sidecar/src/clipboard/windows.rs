//! Windows 剪贴板的读写原语：序号、文本、复制的文件路径（arboard）。
//!
//! 只保留上游 `clipboard.rs` 的 Windows 分支：Linux（X11 选择者、共享实例）与 macOS
//! （NSPasteboard）的检测方式不需要，本产品只做 Windows。

use std::path::PathBuf;

/// 剪贴板序号：变了就说明剪贴板有（过）新内容；不需要读内容，几乎零开销
pub fn sequence() -> u32 {
    unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() }
}

/// 在剪贴板对象上执行操作（Windows 上每次新建实例即可）。
fn with_clipboard<T>(
    f: impl FnOnce(&mut arboard::Clipboard) -> Result<T, arboard::Error>,
) -> Result<T, arboard::Error> {
    f(&mut arboard::Clipboard::new()?)
}

pub fn get_text() -> Result<String, arboard::Error> {
    with_clipboard(|c| c.get_text())
}

pub fn set_text(text: &str) -> Result<(), arboard::Error> {
    with_clipboard(|c| c.set_text(text))
}

/// 剪贴板里复制的文件路径（没有时是空表）
pub fn file_list() -> Result<Vec<PathBuf>, arboard::Error> {
    with_clipboard(|c| c.get().file_list())
}
