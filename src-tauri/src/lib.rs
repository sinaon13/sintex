mod compiler;
mod files;
mod synctex;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            files::read_text_file,
            files::write_text_file,
            files::read_binary_base64,
            files::resolve_asset_path,
            files::list_project_files,
            files::create_from_template,
            files::copy_image_to_project,
            compiler::check_tex_environment,
            compiler::compile_tex,
            synctex::synctex_forward,
            synctex::synctex_reverse,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SinTeX");
}
