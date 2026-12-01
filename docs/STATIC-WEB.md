# Expo 정적 웹 배포와 복구

기본 구성은 CloudFront → ALB → Nginx이며, 동일 이미지에 포함된 HTML과 API가 함께 배포된다. 선택적 정적 웹 구성에서는 배포가 검증한 동일 CI ZIP의 Expo 결과를 전용 비공개 S3 버킷에 저장한다. API·WebSocket 요청은 기존 앱 origin과 캐시 비활성 정책을 유지한다. 정적 전환을 켜도 온라인 API 수는 하나다.

## origin 전환 준비

1. 승인된 계정에서 기존 배포의 distribution ID, 실제 서비스의 API 이미지 digest, 그 digest에 붙은 불변 main commit 태그를 확인한다. 같은 소스의 성공한 CI run에서 `code-release.zip`, `code-release.sha256`, `source-revision.txt`를 받는다. 원본 manifest의 모든 멤버 체크섬과 revision을 검증한다.
2. 기존 distribution ID를 인자로 `infra/aws/static-web-bucket.json`의 change set을 검토한다. 새 버킷은 버전 보관, 모든 퍼블릭 ACL 차단, 전송 중 TLS, 조건부 객체 생성, 전용 OAC distribution 읽기만 설정한다. 개인 원본·모델이 있는 버킷을 재사용하지 않는다.
3. 처음에는 버킷 인자를 빼고 실제 업로드 대상 키를 확인한다. 승인된 실행만 두 번째 명령에 버킷을 전달한다. 과거 배포 파일을 삭제하지 않는다.

```sh
REVISION=$(cat release-artifacts/source-revision.txt)
CHECKSUM=$(cat release-artifacts/code-release.sha256)
python infra/aws/static_web.py --archive release-artifacts/code-release.zip --revision "$REVISION" --sha256 "$CHECKSUM"
python infra/aws/static_web.py --archive release-artifacts/code-release.zip --revision "$REVISION" --sha256 "$CHECKSUM" --bucket "$WEB_BUCKET" --region "$AWS_REGION"
```

4. 기존 서비스 stack에서 `StaticWebBucket=$WEB_BUCKET`, `StaticWebRevision=$REVISION`, `StaticWebCd=enabled`로 change set을 만든다. 기존 DB·클러스터·온라인 수량을 보존하는지 확인한다. CloudFront Function은 `/assets/`, `/_expo/static/`는 공유 불변 파일로, SPA의 경로는 revision별 index.html로, 파비콘은 revision별 파일로 연결한다. 기본 HTML과 정적 origin에 인증 forwarding을 붙이지 않는다. `/api`, `/api/*`는 OAC/S3로 보내지 않는다.
5. 초기 KVS가 비어 있는 동안 함수는 검증된 초기 StaticWebRevision을 사용한다. **최초 한 번**, 현재 API와 짝을 확인한 초기 revision을 dedicated store에 조건부로 기록한다. 이미 키가 있으면 실제 값을 대조한다. store ARN은 서비스 stack의 `WebRevisionStoreArn` output을 사용한다. 다음 명령에는 승인된 운영자 권한이 필요하다.

```sh
aws cloudfront-keyvaluestore describe-key-value-store --kvs-arn "$WEB_STORE_ARN"
aws cloudfront-keyvaluestore list-keys --kvs-arn "$WEB_STORE_ARN"
aws cloudfront-keyvaluestore put-key --kvs-arn "$WEB_STORE_ARN" --key revision --value "$REVISION" --if-match "$REVIEWED_STORE_ETAG"
```

6. 기존 OIDC 배포 역할의 `cicd-ecs.json`에 같은 `StaticWebBucket`, `WebRevisionStoreArn`을 적용한다. 두 값이 없으면 추가 S3·KVS 권한은 생성되지 않는다. 활성 시에도 전용 버킷의 web/releases, web/shared 읽기/쓰기 및 해당 store의 GetKey, PutKey, DescribeKeyValueStore만 추가된다. 배포 역할에는 distribution 수정, S3 삭제, 다른 버킷 접근이 필요하지 않다. KVS 제어 요청은 SigV4A라서 지역 STS가 발급한 버전 2 세션 토큰과 CRT가 필요하다. [AWS KVS 제어 API](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/kvs-with-functions-kvp.html)

## 이후 CI/CD 동작

배포 job은 실제 API task 환경에서 웹 origin 모드를 조회한다. 앱 origin은 기존 배포를 따른다. 정적 origin만 수동 pin하고 KVS를 설정하지 않은 구성에서는 짝이 어긋나는 API 단독 배포를 중단한다. 그 모드를 계속 사용하려면 운영자가 같은 revision의 web·API를 함께 조정한다. 실제 정적 CD가 활성화된 경우 다음 절차를 수행한다.

- ECS 시작 revision, 이미지 digest, KVS의 이전 웹 revision·ETag를 기록한다. 이전 웹 revision의 불변 ECR 태그가 현재 API digest와 일치하는지 확인한다. 이전 시도에서 API만 이미 목표 이미지로 전환된 경우는 재개로 표시한다.
- 새 CI ZIP을 검사하고 자산을 먼저 올린 후 HTML을 올린다. 객체가 이미 있으면 SHA256이 같을 때만 재사용한다. 같은 이름의 다른 bytes, 멤버 변조 또는 잘못된 commit이면 배포를 멈춘다.
- API 단일 task 배포가 해당 소스에서 만든 이미지로 안정화되고 직전 task도 예상값이면 캡처한 ETag로만 웹 포인터를 교체한다. 최종 task와 KVS 값을 다시 확인한다. AWS 제어면 확인과 모든 엣지의 전파 완료는 별도다. 실제 HTML, 지연 청크·폰트, SPA 새로고침, 인증 API, WSS와 HTTPS를 점검한다.
- KVS 쓰기 전에 실패하면 기존 웹은 그대로다. 소유한 API revision이고 KVS가 여전히 캡처한 전 상태임을 확인한 경우에만 기존 ECS task로 복원한다. PUT 응답을 잃으면 현재 포인터를 조회한다. 다른 운영자가 전환한 ETag/값에는 쓰지 않는다. AWS 중단 또는 CI 프로세스 강제 종료 시 두 서비스 변경 사이에 불일치가 남을 수 있다. 동일 CI run을 재실행해 현재 이미지가 목표 이미지인지 확인한 뒤 남은 웹 게시를 마친다.

## 짝을 맞춘 롤백과 관측

기본 복구 절차는 마지막 정상 **main push CI run ID**로 수동 deploy workflow를 다시 실행하는 것이다. 이미 있던 immutable image·S3 파일을 재사용하고 동일한 규칙으로 API와 KVS를 함께 확인한다. 외부 운영자가 새로운 변경을 수행한 경우 먼저 현재 release를 대조한다. 중지/롤백에 DB 삭제나 이미지 정리가 필요하지 않다.

특정 배포의 journal로 직전 웹을 복구하려면 먼저 운영자가 해당 이전 taskDefinition으로 API를 되돌리고 안정화를 확인한다. 이때만 아래 명령을 사용할 수 있다. 현재 release ETag가 게시 당시와 일치하고 해당 실행이 성공한 PUT을 소유했을 때만 교체한다. 이전 이미지가 확인되지 않았거나 다른 변경이 있으면 복구를 중단한다.

```sh
python infra/aws/static_web_cd.py restore --journal release-artifacts/web-deployment.json
```

`release-artifacts/web-deployment.json`과 같은 배포의 `ecs-deployment.json`을 함께 보관한다. CloudFront/S3/KVS·요청량 및 비용·엣지 전파는 실제 권한·사용 기록이 있을 때만 측정할 수 있다. 이번에는 실제 AWS mutation을 수행하지 않았다. 로컬에서는 불변 파일 중복과 충돌, 정상 승격/복구, 동시 운영자 변경, CAS 실패와 응답 유실을 검증했다.

```sh
python -m unittest discover -s infra/aws -p test_static_web.py -v
node --test scripts/test-deploy-workflow.cjs
cfn-lint -r ap-northeast-2 -t infra/aws/ecs-service.json infra/aws/cicd-ecs.json infra/aws/static-web-bucket.json
```
