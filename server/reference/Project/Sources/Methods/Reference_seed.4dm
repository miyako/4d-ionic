//%attributes = {"invisible":true}
// Deterministic seed. Data comes from Resources/seed.json (test values only).
var $seed; $row; $status; $companies; $employees : Object
var $company : cs.CompaniesEntity
var $employee : cs.EmployeesEntity
var $user : cs.MobileUsersEntity
var $product : Object
var $payslip : cs.PayslipsEntity
var $meta : cs.MobileMetaEntity
var $blob : Blob
var $picture : Picture

$seed:=JSON Parse(File("/RESOURCES/seed.json").getText())
$companies:={}
$employees:={}

$meta:=ds.MobileMeta.new()
$meta.metaName:="epoch"
$meta.metaValue:=Generate UUID
$status:=$meta.save()

For each ($row; $seed.companies)
	$company:=ds.Companies.new()
	$company.name:=$row.name
	$company.city:=$row.city
	$company.revenue:=$row.revenue
	$status:=$company.save()
	$companies[$row.name]:=$company
End for each 

READ PICTURE FILE(File("/RESOURCES/photo.png").platformPath; $picture)
TEXT TO BLOB("resume of record 1"; $blob; UTF8 text without length)
For each ($row; $seed.employees)
	$employee:=ds.Employees.new()
	$employee.firstName:=$row.firstName
	$employee.lastName:=$row.lastName
	$employee.email:=$row.email
	$employee.salary:=$row.salary
	$employee.birthDate:=$row.birthDate  // JSON Parse already returned a Date
	$employee.startTime:=?09:30:00?
	$employee.active:=$row.active
	$employee.notes:=$row.notes
	$employee.extra:=$row.extra
	$employee.clientRef:=$row.clientRef
	$employee.employer:=$companies[$row.company]
	If ($row.manager#Null)
		$employee.manager:=$employees[$row.manager]
	End if 
	If ($row.media)
		$employee.photo:=$picture
		$employee.resume:=$blob
	End if 
	$status:=$employee.save()
	$employees[$row.clientRef]:=$employee
	If ($row.payslip#Null)
		$payslip:=ds.Payslips.new()
		$payslip.employee:=$employee
		$payslip.period:="2026-11"
		$payslip.amount:=$row.payslip
		$status:=$payslip.save()
	End if 
End for each 

For each ($row; $seed.products)
	$product:=ds["商品"].new()
	$product["コード"]:=$row.code
	$product["名称"]:=$row.name
	$product["価格"]:=$row.price
	$status:=$product.save()
End for each 

For each ($row; $seed.users)
	$user:=ds.MobileUsers.new()
	$user.login:=$row.login
	$user.email:=$row.email
	$user.passwordHash:=Generate password hash($row.password)
	$user.displayName:=$row.displayName
	$user.roleName:=$row.role
	$user.companyID:=($row.company=Null) ? 0 : $companies[$row.company].ID
	$user.verified:=True
	$user.failedCount:=0
	$status:=$user.save()
End for each 
