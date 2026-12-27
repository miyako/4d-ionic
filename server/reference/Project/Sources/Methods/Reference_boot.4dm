//%attributes = {"invisible":true}
// Seeds an empty data file, then starts the web server (CORS list: settings.4DSettings).
var $web; $settings; $status : Object
var $log : 4D.File

$log:=Folder(fk database folder).file("Data/boot.json")
Try
	If (ds.MobileUsers.getCount()=0)
		Reference_seed
	End if 
	$settings:=JSON Parse(File("/RESOURCES/server.json").getText())
	$web:=WEB Server
	If ($web.isRunning)
		$web.stop()
	End if 
	$status:=$web.start({HTTPEnabled: True; HTTPPort: $settings.httpPort; HTTPSEnabled: False; scalableSession: True; keepSession: False})
	$log.setText(JSON Stringify({ok: $status.success; errors: $status.errors; port: $web.HTTPPort; cookie: $web.sessionCookieName; cors: $web.CORSEnabled; corsSettings: $web.CORSSettings; version: Application version(*); users: ds.MobileUsers.getCount(); employees: ds.Employees.getCount(); sessionType: ((Session=Null) ? "none" : String(Session.info.type)); rolesError: File("/LOGS/Roles_Errors.json").exists}; *))
Catch
	$log.setText(JSON Stringify({ok: False; errors: Last errors}; *))
End try
